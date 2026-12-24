import { skillTitle, type Skill } from "./SkillPicker";
import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import {
  RiVerifiedBadgeFill,
  RiBox3Line,
  RiSettings3Line,
  RiArrowRightSLine,
  RiPlugLine,
  RiFolderAddLine,
  RiSearchLine,
  RiArrowLeftLine,
  RiDatabase2Line,
  RiGalleryLine,
  RiPaletteLine,
  RiFlashlightLine,
  RiCheckLine,
  RiFileCopyLine,
  RiCloseLine,
} from "@remixicon/react";
import { Switch } from "@/components/base/switch/switch";
import { Button } from "@/components/base/buttons/button";

type Field = {
  key: string;
  label?: string;
  fields: Field[];
  item_label?: string;
  check?: { tool: string };
  type: "records" | "workspaces" | "choice" | "boolean" | "secret" | "text" | "number";
  required: boolean;
  choices: string[];
};
type Manifest = {
  id: string;
  name: string;
  version: string;
  creator?: string;
  description?: string;
  summary?: string;
  requirements?: string;
  examples?: string[];
  icon?: string;
  permissions: { context?: boolean; exec: boolean; network: string[]; secrets: string[] };
  contributes: {
    mcp?: { command: string[] };
    skills?: { path: string }[];
    hooks: { command: string[]; event: string }[];
    settings: Field[];
    theme?: { stylesheet: string };
  };
};
type Scalar = number | string | boolean | string[] | null;
type Settings = Record<string, Scalar>;
type Rows = Record<string, Settings>;
type Entry = {
  manifest: Manifest;
  official?: boolean;
  in_catalog?: boolean;
  imports_settings?: boolean;
  enabled: boolean;
  selected?: boolean;
  digest: string;
  values: Record<string, Scalar | Rows>;
  error?: string;
  tools?: string[];
  skills?: Skill[];
  disabled_skills?: string[] | null;
};
type Catalog = {
  available?: Entry[];
  workspaces?: string[];
  plugins: (Entry | { path: string; error: string })[];
  theme?: Record<"light" | "dark", Record<string, string>>;
};
type Change = Record<string, unknown>;

export function enabledSkills(catalog?: Catalog): Skill[] {
  return (catalog?.plugins ?? []).flatMap((row) =>
    "manifest" in row && row.enabled
      ? (row.skills ?? []).filter((skill) => !row.disabled_skills?.includes(skill.name))
      : [],
  );
}

export function usePlugins(mode: "light" | "dark", visible = true) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<"read" | "write" | null>(null);
  const sequence = useRef(0);
  const update = useCallback(async (change?: Change) => {
    if (pending.current === "write" || (pending.current && !change)) return false;
    const request = ++sequence.current;
    pending.current = change ? "write" : "read";
    if (change) {
      setBusy(true);
      setError("");
    }
    try {
      const response = await fetch(
        change?.action === "catalog"
          ? "/api/plugins/catalog/" + encodeURIComponent(String(change.id))
          : "/api/plugins",
        change
          ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }
          : undefined,
      );
      if (!response.ok)
        throw new Error((await response.json().catch(() => null))?.error || "Could not load plugins.");
      const data = await response.json();
      if (request === sequence.current) setCatalog(data);
      return true;
    } catch (e) {
      if (request === sequence.current) setError((e as Error).message);
      return false;
    } finally {
      if (request === sequence.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void update();
    };
    refresh();
    window.addEventListener("focus", refresh);
    const interval = visible || catalog?.theme ? window.setInterval(refresh, 15000) : undefined;
    return () => {
      window.removeEventListener("focus", refresh);
      clearInterval(interval);
    };
  }, [update, visible, Boolean(catalog?.theme)]);
  useLayoutEffect(() => {
    const values = catalog?.theme?.[mode] ?? {};
    const style = document.documentElement.style;
    Object.entries(values).forEach(([name, value]) => style.setProperty(name, value));
    return () => Object.keys(values).forEach((name) => style.removeProperty(name));
  }, [catalog?.theme, mode]);
  return { catalog, error, busy, update, setError };
}
type Registry = ReturnType<typeof usePlugins>;
const inputClass =
  "min-w-0 rounded-lg border border-separator-border bg-background-primary-default px-3 py-2 text-body-regular text-text-primary";
function SettingInput({
  field: f,
  current,
  stored,
  edit,
  workspaces,
}: {
  field: Field;
  current: Scalar | undefined;
  stored: Scalar | undefined;
  edit: (value: Scalar | undefined) => void;
  workspaces: string[];
}) {
  const secret = f.type === "secret";
  const label = (f.label || f.key) + (f.required ? " *" : "");
  if (f.type === "boolean" && !f.required) {
    return (
      <Switch isSelected={current === true} onChange={edit}>
        {label}
      </Switch>
    );
  }
  if (f.type === "workspaces") {
    const selected = Array.isArray(current) ? current : [];
    return (
      <fieldset className="col-span-full">
        <legend className="text-body-medium">{label}</legend>
        <p className="text-caption-1-regular text-text-secondary">Leave empty for all workspaces.</p>
        <div className="flex flex-wrap gap-3">
          {Array.from(new Set([...workspaces, ...selected])).map((w) => (
            <label key={w} className="flex items-center gap-2 text-body-regular">
              <input
                type="checkbox"
                checked={selected.includes(w)}
                onChange={(e) => edit(e.target.checked ? [...selected, w] : selected.filter((x) => x !== w))}
              />
              {w}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <div className="flex min-w-0 items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-body-medium">
        {label}
        {f.type === "boolean" || f.type === "choice" ? (
          <select
            required={f.required}
            className={inputClass}
            value={String(current ?? "")}
            onChange={(e) =>
              edit(!e.target.value ? null : f.type === "boolean" ? e.target.value === "true" : e.target.value)
            }
          >
            <option value="">{f.type === "boolean" ? "Default" : "Select…"}</option>
            {(f.type === "boolean" ? ["true", "false"] : f.choices).map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        ) : (
          <input
            className={inputClass}
            type={secret ? "password" : f.type}
            required={f.required && !(secret && stored)}
            autoComplete={secret ? "new-password" : "off"}
            step={f.type === "number" ? "any" : undefined}
            placeholder={
              secret
                ? current === null
                  ? "Clears on save"
                  : stored
                    ? "Saved · enter to replace"
                    : "Not set"
                : undefined
            }
            value={String(current ?? "")}
            onChange={(e) => {
              const value = e.target.value;
              if (secret && !value) edit(undefined);
              else edit(f.type === "number" ? (value ? e.target.valueAsNumber : null) : value);
            }}
          />
        )}
      </label>
      {secret && stored && (
        <button type="button" className="p-2 text-body-regular" onClick={() => edit(null)}>
          Clear
        </button>
      )}
    </div>
  );
}

function SettingsForm({
  entry,
  registry,
  fields,
  group,
  record,
  onClose,
}: {
  entry: Entry;
  registry: Registry;
  fields: Field[];
  group?: Field;
  record?: string;
  onClose?: () => void;
}) {
  const [changes, setChanges] = useState<Settings>({});
  const [saved, setSaved] = useState(false);
  const stored = group ? ((entry.values[group.key] as Rows)?.[record!] ?? {}) : (entry.values as Settings);
  return (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const values = group ? { [group.key]: { [record!]: changes } } : changes;
        if (
          await registry.update({ action: "settings", id: entry.manifest.id, digest: entry.digest, values })
        ) {
          setChanges({});
          setSaved(true);
          onClose?.();
        }
      }}
    >
      {fields.map((f) => (
        <SettingInput
          key={f.key}
          field={f}
          current={
            Object.hasOwn(changes, f.key) ? changes[f.key] : f.type === "secret" ? undefined : stored[f.key]
          }
          stored={stored[f.key]}
          workspaces={registry.catalog?.workspaces ?? []}
          edit={(value) => {
            const next = { ...changes };
            if (value === undefined) delete next[f.key];
            else next[f.key] = value;
            setChanges(next);
            setSaved(false);
          }}
        />
      ))}
      <div className="col-span-full flex items-center gap-2">
        <Button
          size="small"
          variant="secondary"
          type="submit"
          disabled={registry.busy || !Object.keys(changes).length}
        >
          {group ? "Save " + (group.item_label || "record") : "Save settings"}
        </Button>
        {onClose && (
          <Button size="small" variant="ghost" type="button" onClick={onClose}>
            Cancel
          </Button>
        )}
        {saved && <span role="status">Saved</span>}
      </div>
    </form>
  );
}

function Records({ entry, field, registry }: { entry: Entry; field: Field; registry: Registry }) {
  const [editing, setEditing] = useState<string>();
  const [tested, setTested] = useState<string>();
  const rows = (entry.values[field.key] ?? {}) as Rows;
  const id = entry.manifest.id;
  const digest = entry.digest;
  return (
    <section className="mt-5 border-t border-separator-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-body-medium">{field.label || field.key}</h4>
        <Button
          variant="secondary"
          size="small"
          disabled={!!editing || registry.busy}
          onClick={() => setEditing(crypto.randomUUID())}
        >
          Add {field.item_label || "record"}
        </Button>
      </div>
      {Object.entries(rows).map(([key, row]) => (
        <div key={key} className="mt-2 flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 text-body-regular wrap-anywhere">
            {String(row[field.fields[0].key] ?? key)}
            {tested === key && (
              <span role="status" className="ml-2 text-caption-1-regular">
                Test passed
              </span>
            )}
          </div>
          {field.check && entry.enabled && (
            <Button
              size="small"
              variant="ghost"
              disabled={registry.busy || !!editing}
              onClick={async () => {
                setTested(undefined);
                if (await registry.update({ action: "check", id, digest, key: field.key, record: key }))
                  setTested(key);
              }}
            >
              Test
            </Button>
          )}
          <Button
            size="small"
            variant="ghost"
            disabled={!!editing || registry.busy}
            onClick={() => {
              setEditing(key);
              setTested(undefined);
            }}
          >
            Edit
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={!!editing || registry.busy}
            onClick={() => {
              if (window.confirm("Delete this " + (field.item_label || "record") + " and its saved secrets?"))
                void registry.update({
                  action: "settings",
                  id,
                  digest,
                  values: { [field.key]: { [key]: null } },
                });
            }}
          >
            Delete
          </Button>
        </div>
      ))}
      {editing && (
        <SettingsForm
          entry={entry}
          registry={registry}
          fields={field.fields}
          group={field}
          record={editing}
          onClose={() => setEditing(undefined)}
        />
      )}
    </section>
  );
}

type Section = "Store" | "Installed";

function PluginIcon({ manifest, large = false }: { manifest: Manifest; large?: boolean }) {
  const [Icon, color] =
    manifest.icon === "database"
      ? [RiDatabase2Line, "bg-teal-700"]
      : manifest.icon === "gallery"
        ? [RiGalleryLine, "bg-violet-600"]
        : manifest.contributes.theme
          ? [RiPaletteLine, "bg-indigo-600"]
          : manifest.contributes.hooks.length
            ? [RiFlashlightLine, "bg-amber-700"]
            : [RiPlugLine, "bg-slate-700"];
  return (
    <span
      className={`inline-grid shrink-0 place-items-center text-white ${color} ${large ? "size-16 rounded-[18px]" : "size-11 rounded-xl"}`}
    >
      <Icon aria-hidden className={large ? "size-9" : "size-6"} />
    </span>
  );
}

function Publisher({ entry }: { entry: Entry }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 text-caption-1-regular text-text-secondary">
      <span className="truncate">
        {entry.manifest.creator ? "By " + entry.manifest.creator : "Local plugin"}
      </span>
      {entry.official && (
        <span title="Official" className="inline-flex">
          <RiVerifiedBadgeFill aria-hidden className="size-4 text-blue-500" />
          <span className="sr-only">Official</span>
        </span>
      )}
    </span>
  );
}

function PluginCard({
  entry,
  section,
  installed,
  open,
}: {
  entry: Entry;
  section: Section;
  installed: boolean;
  open: () => void;
}) {
  const m = entry.manifest;
  return (
    <button
      type="button"
      data-plugin={m.id}
      onClick={open}
      className="group flex min-w-0 cursor-pointer flex-col gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-5 text-left transition-colors hover:border-separator-border-strong hover:bg-background-secondary-default focus-visible:outline-border-focus-ring"
    >
      <span className="flex w-full items-center gap-3">
        <PluginIcon manifest={m} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body-medium text-text-primary">{m.name}</span>
          <Publisher entry={entry} />
        </span>
        {installed && (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-caption-1-regular text-text-secondary">
            {section === "Store" ? (
              <>
                <RiCheckLine className="size-4" aria-hidden />
                Installed
              </>
            ) : (
              <>
                <span
                  className={`size-1.5 rounded-full ${entry.enabled ? "bg-emerald-500" : "bg-text-tertiary"}`}
                />
                {entry.enabled ? "Enabled" : "Disabled"}
              </>
            )}
          </span>
        )}
      </span>
      <span className="line-clamp-2 wrap-anywhere text-body-regular text-text-secondary">
        {m.summary || m.description || features(m).join(" · ")}
      </span>
    </button>
  );
}

function features(m: Manifest) {
  const c = m.contributes;
  return [
    c.mcp && "MCP tools",
    c.skills?.length ? "Skills" : null,
    c.hooks.length > 0 && "Event hooks",
    c.theme && "Theme",
    c.settings.length > 0 && "Settings",
  ].filter(Boolean);
}

function Examples({ items }: { items: string[] }) {
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(""), 1800);
      return () => clearTimeout(timer);
    }
  }, [copied]);
  return (
    <section>
      <h3 className="mb-3 text-body-medium">Try asking</h3>
      <div className="divide-y divide-separator-border overflow-hidden rounded-2xl border border-separator-border">
        {items.map((item, i) => (
          <button
            key={i}
            type="button"
            title="Copy prompt"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(item);
                setCopied(item);
                setFailed(false);
              } catch {
                setFailed(true);
              }
            }}
            className="flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left text-body-regular hover:bg-background-secondary-default"
          >
            <span className="wrap-anywhere">{item}</span>
            {copied === item ? (
              <span className="text-caption-1-regular" role="status">
                Copied
              </span>
            ) : (
              <RiFileCopyLine aria-hidden className="size-4 shrink-0 text-text-tertiary" />
            )}
          </button>
        ))}
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-body-regular">
          Clipboard access is unavailable.
        </p>
      )}
    </section>
  );
}

function SkillList({ entry, managing, registry }: { entry: Entry; managing: boolean; registry: Registry }) {
  const [expanded, setExpanded] = useState(false);
  const skills = entry.skills ?? [];
  const shown = managing || expanded ? skills : skills.slice(0, 5);
  return (
    <section>
      <h3 className="border-b border-separator-border pb-3 text-body-medium">
        Skills <span className="ml-1 text-text-tertiary">{skills.length}</span>
      </h3>
      <div className={managing ? "divide-y divide-separator-border" : "pt-2"}>
        {shown.map((skill) => {
          const title = skillTitle(skill.name);
          const selected = !entry.disabled_skills?.includes(skill.name);
          return (
            <div key={skill.name} className="flex items-center gap-4">
              {!managing && <RiBox3Line aria-hidden className="size-5 shrink-0 text-violet-500" />}
              <details className="group min-w-0 flex-1 py-2.5">
                <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 flex-1">
                    <span className="block text-body-medium wrap-anywhere">{title}</span>
                    <span
                      className={`mt-1 text-caption-1-regular text-text-secondary wrap-anywhere group-open:line-clamp-none ${managing ? "line-clamp-2" : "line-clamp-1"}`}
                    >
                      {skill.description}
                    </span>
                  </span>
                  <RiArrowRightSLine
                    aria-hidden
                    className="size-4 shrink-0 text-text-tertiary group-open:rotate-90"
                  />
                </summary>
                <code className="mt-2 block text-caption-1-medium wrap-anywhere">${skill.name}</code>
              </details>
              {managing && (
                <Switch
                  aria-label={title}
                  isSelected={selected}
                  isDisabled={registry.busy || !entry.enabled}
                  onChange={(enabled) =>
                    void registry.update({
                      action: "skill",
                      id: entry.manifest.id,
                      digest: entry.digest,
                      name: skill.name,
                      enabled,
                    })
                  }
                />
              )}
            </div>
          );
        })}
      </div>
      {shown.length < skills.length && (
        <button
          type="button"
          className="mt-2 cursor-pointer text-caption-1-medium text-text-secondary hover:text-text-primary"
          onClick={() => setExpanded(true)}
        >
          See {skills.length - shown.length} more skills
        </button>
      )}
    </section>
  );
}

function PluginDetail({
  entry,
  installed,
  registry,
  onRemoved,
}: {
  entry: Entry;
  installed: boolean;
  registry: Registry;
  onRemoved: () => void;
}) {
  const { manifest: m, enabled, digest } = entry;
  const [showSettings, setShowSettings] = useState(false);
  const managing = installed && showSettings;
  const { id, name, permissions, contributes: c } = m;
  const scalar = c.settings.filter((f) => f.type !== "records");
  const commands = [...(c.mcp ? [c.mcp.command] : []), ...c.hooks.map((h) => h.command)];
  const access = [
    permissions.exec ? "Can run commands" : "No commands launched by the plugin host",
    ...(entry.skills?.length
      ? [
          "Agents can read these instructions and run bundled scripts with their usual permissions.",
          ...entry.skills.map((skill) => skill.name),
        ]
      : []),
    ...(permissions.context ? ["Receives workspace, working directory and stage"] : []),
    ...commands.map((cmd) => JSON.stringify(cmd)),
    "Network destinations: " + (permissions.network.join(", ") || "None declared"),
    "Secret fields: " + (permissions.secrets.join(", ") || "None"),
  ];
  const toggle = () => {
    if (!installed) return registry.update({ action: "catalog", id });
    if (
      !enabled &&
      !window.confirm(
        [
          "Enable " + name + " for all workspaces?",
          ...access,
          ...(permissions.exec
            ? [
                "Commands run as your OS user and can access files, credentials, other workspaces and networks. Network declarations are informational.",
              ]
            : []),
        ].join("\n\n"),
      )
    )
      return;
    return registry.update(enabled ? { action: "disable", id } : { action: "enable", id, digest });
  };
  return (
    <article className="flex flex-col gap-7 pb-10">
      <header>
        <div className="flex flex-wrap items-center gap-4">
          <PluginIcon manifest={m} large />
          <div className="min-w-0 flex-1 basis-36">
            <h2 className="wrap-anywhere text-title-2-semibold">{name}</h2>
            <Publisher entry={entry} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {installed && !!entry.skills?.length && (
              <Button
                size="small"
                variant="secondary"
                leadingIcon={managing ? undefined : RiSettings3Line}
                onClick={() => setShowSettings(!managing)}
              >
                {managing ? "View details" : "Settings"}
              </Button>
            )}
            {enabled && c.theme && (
              <Button
                size="small"
                variant="secondary"
                disabled={registry.busy}
                onClick={() => void registry.update({ action: "theme", id: entry.selected ? null : id })}
              >
                {entry.selected ? "Restore default" : "Apply theme"}
              </Button>
            )}
            <Button
              variant={enabled ? "secondary" : "primary"}
              className="rounded-full px-5"
              disabled={registry.busy}
              onClick={() => void toggle()}
            >
              {!installed ? "Install" : enabled ? "Disable" : "Enable"}
            </Button>
          </div>
        </div>
        <p className="mt-5 wrap-anywhere text-body-regular leading-relaxed text-text-secondary">
          {managing
            ? enabled
              ? "Choose which skills agents can use in this plugin."
              : "Enable this plugin to manage its skills."
            : m.description || m.summary}
        </p>
        {!installed && entry.imports_settings && (
          <p className="mt-3 text-body-medium">
            Installing moves your existing settings and encrypted credentials into this plugin. It starts
            disabled.
          </p>
        )}
        {entry.error && (
          <p role="alert" className="mt-3 text-body-regular text-text-error-primary">
            {entry.error}
          </p>
        )}
      </header>
      {installed && c.settings.length > 0 && (
        <section className="border-t border-separator-border pt-5">
          <h3 className="text-body-medium">Settings</h3>
          <p className="mt-1 text-caption-1-regular text-text-secondary">
            Changes apply to all workspaces on this device.
          </p>
          {scalar.length > 0 && <SettingsForm entry={entry} registry={registry} fields={scalar} />}
          {c.settings
            .filter((f) => f.type === "records")
            .map((field) => (
              <Records key={field.key} entry={entry} field={field} registry={registry} />
            ))}
        </section>
      )}
      {!!entry.skills?.length && <SkillList entry={entry} registry={registry} managing={managing} />}
      {!managing && (
        <>
          {m.examples?.length ? <Examples items={m.examples} /> : null}
          <section>
            <h3 className="mb-3 text-body-medium">Information</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-body-regular [&>dt]:text-text-secondary [&>dd]:wrap-anywhere">
              {m.creator && (
                <>
                  <dt>Developer</dt>
                  <dd>{m.creator}</dd>
                </>
              )}
              <dt>Version</dt>
              <dd>{m.version}</dd>
              <dt>Includes</dt>
              <dd>{features(m).join(", ")}</dd>
              {m.requirements && (
                <>
                  <dt>Requires</dt>
                  <dd>{m.requirements}</dd>
                </>
              )}
              <dt>Package ID</dt>
              <dd>{id}</dd>
            </dl>
          </section>
          <details className="border-y border-separator-border py-4 text-body-regular text-text-secondary">
            <summary className="cursor-pointer text-body-medium text-text-primary">
              Permissions and tools
            </summary>
            <div className="mt-3 space-y-2 wrap-anywhere">
              {access.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
              {c.hooks.length > 0 && <p>Events · {c.hooks.map((h) => h.event).join(", ")}</p>}
              {entry.tools?.length ? <p>Tools · {entry.tools.join(", ")}</p> : null}
            </div>
          </details>
        </>
      )}
      {installed && (
        <div>
          <Button
            variant="secondary"
            size="small"
            className="text-text-error-primary"
            disabled={registry.busy}
            onClick={async () => {
              if (
                window.confirm(
                  "Remove " + name + " and permanently delete its installed files, settings and grants?",
                ) &&
                (await registry.update({ action: "remove", id }))
              )
                onRemoved();
            }}
          >
            Remove plugin
          </Button>
        </div>
      )}
    </article>
  );
}

export function Plugins({ registry }: { registry: Registry }) {
  const [section, setSection] = useState<Section>("Store");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [picking, setPicking] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const scroll = useRef(0);
  const { catalog, busy, error, setError, update } = registry;
  const installed = (catalog?.plugins ?? []).filter((row): row is Entry => "manifest" in row);
  const invalid = (catalog?.plugins ?? []).filter((row) => "path" in row);
  const store = [...(catalog?.available ?? []), ...installed.filter((e) => e.in_catalog)];
  const current =
    installed.find((e) => e.manifest.id === selected) ?? store.find((e) => e.manifest.id === selected);
  const entries = section === "Installed" ? installed : store;
  const term = query.trim().toLowerCase();
  const matches = entries.filter(({ manifest: m }) =>
    [m.name, m.id, m.creator, m.summary, m.description, ...features(m)]
      .join(" ")
      .toLowerCase()
      .includes(term),
  );
  function navigate(next: Section) {
    setQuery("");
    setError("");
    setSection(next);
  }
  function back() {
    setSelected(undefined);
    setError("");
  }
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root) return;
    if (selected) {
      root.scrollTop = 0;
      root.querySelector<HTMLButtonElement>("[data-back]")?.focus({ preventScroll: true });
    } else if (previous.current) {
      root.scrollTop = scroll.current;
      const card = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-plugin]")).find(
        (el) => el.dataset.plugin === previous.current,
      );
      (card ?? root.querySelector<HTMLButtonElement>("[aria-pressed=true]"))?.focus({ preventScroll: true });
    }
    previous.current = selected;
  }, [selected]);
  async function installFolder() {
    setPicking(true);
    setError("");
    try {
      const res = await fetch("/api/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw Error("Could not open the folder picker.");
      const path = await res.json();
      if (path && (await update({ action: "install", path }))) navigate("Installed");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPicking(false);
    }
  }
  const alert = error && (
    <div
      role="alert"
      className="my-4 flex items-center justify-between gap-3 text-body-regular text-text-error-primary"
    >
      {error}
      <Button
        variant="secondary"
        size="small"
        onClick={() => {
          setError("");
          void update();
        }}
      >
        Refresh
      </Button>
    </div>
  );
  return (
    <div
      ref={panel}
      className="min-h-0 flex-1 overflow-auto bg-background-primary-default px-4 py-5 text-text-primary sm:px-8 sm:py-8"
    >
      {selected ? (
        <div className="mx-auto max-w-2xl">
          <button
            data-back
            type="button"
            className="mb-7 inline-flex cursor-pointer items-center gap-2 text-body-medium text-text-secondary hover:text-text-primary"
            onClick={back}
          >
            <RiArrowLeftLine aria-hidden className="size-5" />
            Back to {section}
          </button>
          {alert}
          {current ? (
            <PluginDetail
              key={current.digest}
              entry={current}
              installed={installed.includes(current)}
              registry={registry}
              onRemoved={back}
            />
          ) : (
            <p role="status">This plugin is no longer available.</p>
          )}
        </div>
      ) : (
        <div className="mx-auto max-w-5xl">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav
              aria-label="Plugin sections"
              className="inline-flex gap-1 rounded-full bg-background-secondary-default p-1"
            >
              {(["Store", "Installed"] as const).map((tab) => (
                <button
                  type="button"
                  key={tab}
                  aria-pressed={tab === section}
                  onClick={() => {
                    if (tab !== section) navigate(tab);
                  }}
                  className={`h-9 cursor-pointer rounded-full px-4 text-body-medium transition-colors ${tab === section ? "bg-background-primary-default text-text-primary shadow-sm" : "text-text-secondary hover:text-text-primary"}`}
                >
                  {tab}
                </button>
              ))}
            </nav>
            <Button
              size="small"
              variant="secondary"
              className="rounded-full"
              leadingIcon={RiFolderAddLine}
              disabled={busy || picking}
              onClick={() => void installFolder()}
            >
              Install from folder
            </Button>
          </div>
          {alert}
          <div className="relative mt-5 flex items-center">
            <RiSearchLine
              aria-hidden
              className="pointer-events-none absolute left-4 size-5 text-text-tertiary"
            />
            <input
              type="text"
              aria-label="Search plugins"
              placeholder={section === "Store" ? "Search plugins" : "Search installed plugins"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-12 w-full rounded-full border border-separator-border bg-background-primary-default px-12 text-body-regular placeholder:text-text-tertiary focus:outline-border-focus-ring"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-2 grid size-9 cursor-pointer place-items-center rounded-full hover:bg-background-secondary-hover"
              >
                <RiCloseLine className="size-5" />
              </button>
            )}
          </div>
          {!catalog && !error && (
            <p role="status" className="mt-6 text-body-regular text-text-secondary">
              Loading plugins…
            </p>
          )}
          <div className="mt-6 grid grid-cols-1 gap-4 @2xl/shell:grid-cols-2 @5xl/shell:grid-cols-3">
            {matches.map((entry) => (
              <PluginCard
                key={entry.manifest.id}
                entry={entry}
                installed={installed.includes(entry)}
                section={section}
                open={() => {
                  scroll.current = panel.current?.scrollTop ?? 0;
                  setError("");
                  setSelected(entry.manifest.id);
                }}
              />
            ))}
          </div>
          {section === "Installed" &&
            invalid.map((row) => (
              <p role="alert" key={row.path} className="mt-4 text-body-regular text-text-error-primary">
                {row.path} · {row.error}
              </p>
            ))}
          {catalog && !matches.length && (section === "Store" || !invalid.length || term) && (
            <div className="mx-auto flex max-w-sm flex-col items-center gap-3 py-16 text-center">
              <RiPlugLine aria-hidden className="size-8 text-text-tertiary" />
              <p role="status" className="text-body-medium">
                {term
                  ? "No matching plugins"
                  : section === "Installed"
                    ? "No plugins installed"
                    : "No plugins available"}
              </p>
              {term ? (
                <p className="text-body-regular text-text-secondary">Try another name or creator.</p>
              ) : section === "Installed" ? (
                <Button variant="secondary" size="small" onClick={() => navigate("Store")}>
                  Browse Store
                </Button>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
