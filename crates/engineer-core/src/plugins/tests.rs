use super::*;

const BASE: &str = r#"id: demo
name: Demo
version: 1.0.0
permissions: { exec: true, secrets: [token] }
contributes:
  settings:
    - { key: token, type: secret, required: true }
    - { key: mode, type: choice, choices: [one, two] }
"#;

fn fixture(raw: &str) -> (tempfile::TempDir, Registry, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let source = tmp.path().join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("plugin.yaml"), raw).unwrap();
    let registry = Registry::open(&tmp.path().join("config.yaml"));
    (tmp, registry, source)
}
fn install(registry: &mut Registry, path: &Path) -> String {
    let list = registry
        .change(Change::Install { path: path.into() }, &[])
        .unwrap();
    let row = &list["plugins"][0];
    assert_eq!(row["enabled"], false);
    row["digest"].as_str().unwrap().into()
}
fn enable(digest: &str) -> Change {
    Change::Enable {
        id: "demo".into(),
        digest: digest.into(),
    }
}
fn settings(digest: &str, values: Value) -> Change {
    Change::Settings {
        id: "demo".into(),
        digest: digest.into(),
        values: values.as_object().unwrap().clone(),
    }
}

#[test]
fn settings_are_atomic_and_secrets_never_round_trip() {
    let (_tmp, mut r, source) = fixture(BASE);
    let d = install(&mut r, &source);
    assert!(r.change(enable(&d), &[]).is_err());
    let secret = "unique-credential";
    let list = r
        .change(settings(&d, json!({"token":secret,"mode":"one"})), &[])
        .unwrap();
    assert!(!list.to_string().contains(secret));
    assert_eq!(list["plugins"][0]["values"]["token"], true);
    let config = r.root().join("demo/config.yaml");
    let before = fs::read_to_string(&config).unwrap();
    assert!(!before.contains(secret));
    for invalid in [
        json!({"mode":"other"}),
        json!({"token":null}),
        json!({"unknown":1}),
    ] {
        assert!(r.change(settings(&d, invalid), &[]).is_err());
        assert_eq!(fs::read_to_string(&config).unwrap(), before);
    }
    r.change(settings(&d, json!({"mode":"two"})), &[]).unwrap();
    r.change(enable(&d), &[]).unwrap();
    let r = Registry::open(&r.global);
    let env = r.active("demo").unwrap().environment(&r.global).unwrap();
    assert_eq!(env["ENGINEER_PLUGIN_TOKEN"], secret);
    assert_eq!(env["ENGINEER_PLUGIN_MODE"], "two");
    assert!(!fs::read_to_string(r.base.join("plugin-audit.jsonl"))
        .unwrap()
        .contains(secret));
}

#[test]
fn reject_untrusted_package_shapes() {
    for raw in [
        BASE.replace("id: demo", "id: Bad"),
        BASE.replace("id: demo", "id: ../escape"),
        BASE.replace("exec: true", "exec: false") + "  mcp: {command: [bad]}\n",
        BASE.to_string() + "  hooks: [{event: delivered, command: []}]\n",
        BASE.to_string() + "  theme: {stylesheet: ../outside}\n",
        BASE.replace("type: secret", "type: secret, default: leaked"),
        BASE.replace("key: mode", "key: token"),
        BASE.to_string() + "  unknown: true\n",
    ] {
        let (_tmp, r, source) = fixture(&raw);
        assert!(r.install(&source).is_err(), "{raw}");
    }
    let (_tmp, r, source) = fixture(BASE);
    fs::write(source.join("config.yaml"), "{}").unwrap();
    assert!(r.install(&source).is_err());
    #[cfg(unix)]
    {
        fs::remove_file(source.join("config.yaml")).unwrap();
        std::os::unix::fs::symlink(source.join("plugin.yaml"), source.join("alias")).unwrap();
        assert!(r.install(&source).is_err());
    }
}

#[test]
fn theme_requires_two_safe_variants_and_renewed_selection() {
    let raw = r#"id: demo
name: Theme
version: '1'
permissions: {}
contributes: {theme: {stylesheet: theme.css}}"#;
    let (_tmp, mut r, source) = fixture(raw);
    let good = ":root {--color-text-primary:#123456;} .dark {--color-text-primary:#fedcba;}";
    for invalid in [
        good.replace(".dark", "body"),
        good.replace("#123456", "url(file)"),
        good.replace("--color-text-primary", "width"),
        good.split_once(".dark").unwrap().0.into(),
    ] {
        fs::write(source.join("theme.css"), invalid).unwrap();
        assert!(r.install(&source).is_err());
    }
    fs::write(source.join("theme.css"), good).unwrap();
    let d = install(&mut r, &source);
    assert!(r.install(&source).is_err());
    r.change(enable(&d), &[]).unwrap();
    let list = r
        .change(
            Change::Theme {
                id: Some("demo".into()),
            },
            &[],
        )
        .unwrap();
    assert_eq!(list["theme"]["dark"]["--color-text-primary"], "#fedcba");
    let mut restarted = Registry::open(&r.global);
    fs::write(r.root().join("demo/theme.css"), "body{}").unwrap();
    assert!(restarted.list().unwrap()["theme"].is_null());
    assert!(restarted.active("demo").is_err());
    fs::write(r.root().join("demo/theme.css"), good).unwrap();
    assert!(restarted.change(enable(&d), &[]).unwrap()["theme"].is_null());
}

#[cfg(unix)]
#[test]
fn stdio_discovery_routing_and_revocation() {
    let raw = r#"id: demo
name: Demo
version: '1'
permissions: {exec: true}
contributes: {mcp: {command: [sh, server.sh]}}"#;
    let (tmp, mut r, source) = fixture(raw);
    let marker = tmp.path().join("marker");
    let script = r#"echo started >> "$MARKER"
read -r init
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
read -r initialized
read -r request
case "$request" in
 *tools/list*) echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"ping","inputSchema":{"type":"object"}}]}}';;
 *tools/call*'"name":"ping"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"pong"}]}}';;
 *) exit 1;;
esac
"#
    .replace("$MARKER", marker.to_str().unwrap());
    fs::write(source.join("server.sh"), script).unwrap();
    let d = install(&mut r, &source);
    assert!(!marker.exists());
    assert!(r.change(enable(&d), &["demo_ping".into()]).is_err());
    r.change(enable(&d), &[]).unwrap();
    assert_eq!(r.tools()[0]["name"], "demo_ping");
    assert_eq!(
        r.call("demo_ping", &json!({}), tmp.path()).unwrap()["content"][0]["text"],
        "pong"
    );
    let cached = Registry::open(&r.global);
    r.change(Change::Disable { id: "demo".into() }, &[])
        .unwrap();
    assert!(cached.call("demo_ping", &json!({}), tmp.path()).is_err());
    r.change(enable(&d), &[]).unwrap();
    fs::write(r.root().join("demo/server.sh"), "exit 1").unwrap();
    assert!(r.tools().is_empty());
    assert!(r.call("demo_ping", &json!({}), tmp.path()).is_err());
    assert!(r.change(enable(&d), &[]).is_err());
    r.change(Change::Remove { id: "demo".into() }, &[]).unwrap();
    assert!(source.join("server.sh").exists());
    assert!(!r.root().join("demo").exists());
}

#[test]
fn records_merge_secrets_by_stable_id_and_restrict_command_access() {
    let (_tmp, mut r, source) = fixture(
        r#"id: demo
name: Example
version: "1"
permissions: {secrets: [accounts.token]}
contributes:
  settings:
    - key: accounts
      type: records
      fields:
        - { key: name, type: text, required: true }
        - { key: token, type: secret }
        - { key: private, type: secret }
"#,
    );
    let digest = install(&mut r, &source);
    let fields = json!({"accounts":{"a":{"name":"One","token":"secret-value","private":"private-value"},"b":{"name":"Two"}}});
    let list = r.change(settings(&digest, fields), &[]).unwrap();
    assert!(!list.to_string().contains("secret-value"));
    assert_eq!(list["plugins"][0]["values"]["accounts"]["a"]["token"], true);
    assert!(r
        .change(
            settings(&digest, json!({"accounts":{"a":{"name":null}}})),
            &[]
        )
        .is_err());
    r.change(
        settings(&digest, json!({"accounts":{"a":{"name":"First"},"b":null}})),
        &[],
    )
    .unwrap();
    r.change(enable(&digest), &[]).unwrap();
    let env = r.active("demo").unwrap().environment(&r.global).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&env["ENGINEER_PLUGIN_ACCOUNTS"]).unwrap(),
        json!({"a":{"name":"First","token":"secret-value"}})
    );
    let list = r
        .change(
            settings(&digest, json!({"accounts":{"a":{"token":null}}})),
            &[],
        )
        .unwrap();
    assert_eq!(
        list["plugins"][0]["values"]["accounts"]["a"]["token"],
        false
    );
}

const SKILL_PACKAGE: &str = r#"id: demo
name: Demo
version: '1'
permissions: {}
contributes:
  skills:
    - path: skills/story
"#;
const SKILL: &str =
    "---\nname: story\ndescription: Create stories\n---\nRead the supplied outline.";

#[test]
fn skills_require_approval_and_follow_the_package_digest() {
    let (_tmp, mut registry, source) = fixture(SKILL_PACKAGE);
    let dir = source.join("skills/story");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("SKILL.md"), SKILL.replace('\n', "\r\n")).unwrap();
    let digest = install(&mut registry, &source);
    assert!(registry.skills().is_empty());
    let list = registry.change(enable(&digest), &[]).unwrap();
    assert_eq!(list["plugins"][0]["skills"][0]["name"], "story");
    assert!(registry.tools().is_empty());
    let skills = Registry::open(&registry.global).skills();
    assert_eq!(skills.len(), 1);
    assert!(skills[0]
        .file
        .ends_with("plugins/demo/skills/story/SKILL.md"));
    registry
        .change(Change::Disable { id: "demo".into() }, &[])
        .unwrap();
    assert!(registry.skills().is_empty());
    registry.change(enable(&digest), &[]).unwrap();
    fs::write(skills[0].file.with_file_name("helper.js"), "changed").unwrap();
    assert!(registry.skills().is_empty());
}

#[test]
fn invalid_skill_contributions_cannot_be_installed() {
    for (path, body) in [
        ("../story", Some(SKILL)),
        ("/story", Some(SKILL)),
        ("skills/story", None),
        ("skills/story", Some("missing front matter")),
        (
            "skills/story",
            Some("---\nname: different\ndescription: Wrong directory\n---\nRead."),
        ),
        (
            "skills/story",
            Some("---\nname: story\ndescription: Write\n---\n"),
        ),
    ] {
        let (_tmp, mut registry, source) = fixture(&SKILL_PACKAGE.replace("skills/story", path));
        if let Some(body) = body {
            let dir = source.join("skills/story");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("SKILL.md"), body).unwrap();
        }
        assert!(registry
            .change(Change::Install { path: source }, &[])
            .is_err());
    }
}

#[test]
fn individual_skill_preferences_survive_reenable_and_do_not_affect_siblings() {
    let (_tmp, mut registry, source) =
        fixture(&format!("{SKILL_PACKAGE}    - path: skills/poem\n"));
    for name in ["story", "poem"] {
        let dir = source.join("skills").join(name);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), SKILL.replace("story", name)).unwrap();
    }
    let digest = install(&mut registry, &source);
    let set = |name: &str, enabled| Change::Skill {
        id: "demo".into(),
        digest: digest.clone(),
        name: name.into(),
        enabled,
    };
    assert!(registry.change(set("story", false), &[]).is_err());
    registry.change(enable(&digest), &[]).unwrap();
    assert!(registry.change(set("missing", false), &[]).is_err());
    let data = registry.change(set("story", false), &[]).unwrap();
    assert_eq!(data["plugins"][0]["disabled_skills"], json!(["story"]));
    let mut registry = Registry::open(&registry.global);
    assert_eq!(registry.skills().len(), 1);
    assert_eq!(registry.skills()[0].name, "poem");
    registry
        .change(Change::Disable { id: "demo".into() }, &[])
        .unwrap();
    registry.change(enable(&digest), &[]).unwrap();
    assert_eq!(registry.skills().len(), 1);
    registry.change(set("story", true), &[]).unwrap();
    assert_eq!(registry.skills().len(), 2);
}
