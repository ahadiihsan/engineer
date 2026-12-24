//! Keeps the page's chat types equal to the Rust ones.

use std::collections::BTreeMap;
use std::path::PathBuf;

use ts_rs::{Config, TypeVisitor, TS};

use super::protocol::{ChatClientMsg, ChatServerEvent};

const UPDATE_VAR: &str = "UPDATE_CHAT_TYPES";
const HEADER: &str =
    "// Generated from the Rust chat protocol. Do not edit by hand. To update it, run:\n\
    // UPDATE_CHAT_TYPES=1 cargo test -p engineer-server chat_types\n";

/// Collects a type and everything it is made of, sorted by name.
struct Declarations {
    config: Config,
    found: BTreeMap<String, String>,
}

impl TypeVisitor for Declarations {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        // Built-in types such as strings have no declaration of their own.
        if T::output_path().is_none() {
            return;
        }
        let name = T::ident(&self.config);
        let decl = T::decl(&self.config);
        if let Some(known) = self.found.get(&name) {
            assert_eq!(known, &decl, "two different types are called {name}");
            return;
        }
        self.found.insert(name, decl);
        T::visit_dependencies(self);
    }
}

fn generate() -> String {
    let mut types = Declarations {
        // JSON numbers arrive as `number` in the page.
        config: Config::new().with_large_int("number"),
        found: BTreeMap::new(),
    };
    types.visit::<ChatServerEvent>();
    types.visit::<ChatClientMsg>();
    types.found.values().fold(HEADER.to_string(), |file, decl| {
        // One message per line, so a change is easy to see in a diff.
        let decl = decl
            .replace("{ \"type\"", "\n  | { \"type\"")
            .replace(" | \n", "\n")
            .replace(" = \n", " =\n");
        format!("{file}\nexport {decl}\n")
    })
}

#[test]
fn chat_types_in_the_page_are_up_to_date() {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../web/src/generated/chat.ts");
    let current = generate();
    if std::env::var_os(UPDATE_VAR).is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &current).unwrap();
    }
    let saved = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .replace("\r\n", "\n");
    assert!(
        saved == current,
        "The chat messages changed. Run `{UPDATE_VAR}=1 cargo test -p engineer-server chat_types` \
         and commit web/src/generated/chat.ts."
    );
}
