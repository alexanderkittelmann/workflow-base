// Documentation drift check (workflow-base#50): names that Markdown puts in backticks must still
// exist in the code. Checked: file paths, class names, database tables, API paths, the API spec
// version, Java/Node majors and Liquibase changeset numbers.
//
// Precision beats recall. A report full of false alarms is not read, so every rule only judges a
// token it can place with confidence and stays silent (or counts it as "not checkable") otherwise:
//   - a line that talks about the past ("removed", "dropped", "since API 17.0.0") is history;
//   - placeholders (`<slug>`, `...`, `{a,b}`), URLs and fenced code blocks are examples;
//   - without the related repositories a name that is missing here may live there: not judged.
// A deliberate mention can be silenced with `<!-- doc-drift: ignore -->` on the line or the line above.
//
// Env (set by action.yml): SOURCE_DIR (checkout under test), SOURCE_NAME, RELATED_DIR (one checkout
// per sub-directory), EXPECTED_REPOS, EXCLUDE, TABLE_PREFIX, OPENAPI_FILE, FAIL_ON_FINDINGS;
// GITHUB_STEP_SUMMARY / GITHUB_OUTPUT from the runner. Node only: the build runner has no jq/python.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_EXCLUDE = ['**/audits/**', '**/archive/**', '**/handover/**', '**/HANDOVER.md', '**/CHANGELOG.md'];

const CODE = /\.(java|kt|ts|js|mjs|cjs|svelte|py|sh|sql|xml|ya?ml|json|properties|html|css|toml|conf|tf)$/i;
const FILE_EXT = /\.(java|kt|ts|js|mjs|cjs|svelte|py|sh|ps1|sql|xml|ya?ml|json|properties|html|css|toml|md|tf|pdf)$/i;
const GENERATED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
const COMMON_DIR = /^(docs?|api|app|apps|src|scripts|config)$/;
const MAX_FILE_BYTES = 2_000_000;

// Wording that marks a line as history, plan or counter-example, English and German.
const HISTORY =
  /\b(removed?|removes|drop(s|ped)?|delet(ed?|es)|retired?|renamed?|replac(ed|es)|former(ly)?|legacy|vestigial|histor(y of|ical(ly)?)|obsolete|deprecated|superseded|no longer|went (with|away)|lost|original(ly)?|would have|not? .{0,30}(exist|any ?more)|used to|was split|were split|moved (to|from|out)|instead of|never|until|before|old|ex-|gone|planned|todo|entfernt|entfällt|gelöscht|gestrichen|umbenannt|ersetzt|ehemal\w*|früher\w*|veraltet|abgelöst|nicht mehr|gibt es nicht|statt|bisher\w*|vormals|geplant|vorher|überholt|historisch\w*)\b/i;
// "Deleted: `A`, `B`, ..." covers the rest of its paragraph, however many lines the list has.
const HISTORY_LIST = /\b(deleted|removed|dropped|retired|gelöscht|entfernt|gestrichen)\b[^.:]{0,40}:/i;
const IGNORE = /<!--\s*doc-drift:\s*ignore\s*-->/;
const PLACEHOLDER = /[<>…$%{}[\]()|"'=,;\\]|\.\.\.|^\.+\/?$|NN|XX|YYYY|\bfoo\b|\bpath\/to\b|\bexample\b/;

/** Turns a glob (`*`, `**`) into an anchored RegExp. */
export function globToRegExp(glob) {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/|\*\*|\*|\?/g, (m) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[m]);
  return new RegExp(`^${body}$`);
}

/** Drops comments, so a class that only survives in a "replaces OldThing" comment does not count as existing. */
export function stripComments(file, text) {
  if (/\.(java|kt|ts|js|mjs|cjs|svelte|css)$/i.test(file)) {
    return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:"'`\\])\/\/.*$/gm, '$1');
  }
  if (/\.(xml|html)$/i.test(file)) return text.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\.(ya?ml|py|sh|toml|properties)$/i.test(file)) return text.replace(/^\s*#.*$/gm, '');
  return text;
}

/** `/a/{id}/b` and `/a/{key}/b` are the same path. */
export function normalizeApiPath(apiPath) {
  return apiPath
    .replace(/[?#].*$/, '')
    .replace(/\{[^}]*\}/g, '{}')
    .replace(/(.)\/$/, '$1');
}

/** Tables that exist after replaying the changelogs in order; rollback blocks do not count. */
export function replayTables(changelogs, prefix) {
  const live = new Set();
  const dropped = new Set();
  const add = (name) => {
    live.add(name);
    dropped.delete(name);
  };
  const drop = (name) => {
    if (live.delete(name)) dropped.add(name);
  };
  const statement = new RegExp(
    [
      `<(createTable|dropTable)\\b[^>]*?\\btableName="(${prefix}\\w+)"`,
      `<renameTable\\b([^>]*)>`,
      `\\b(create|drop)\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?(?:\\w+\\.)?"?(${prefix}\\w+)`,
      `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?"?(${prefix}\\w+)"?\\s+rename\\s+to\\s+"?(${prefix}\\w+)`,
    ].join('|'),
    'gi',
  );
  for (const text of changelogs) {
    const forward = text.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<rollback\b[^>]*?(\/>|>[\s\S]*?<\/rollback>)/gi, ' ');
    for (const m of forward.matchAll(statement)) {
      if (m[1]) (m[1].toLowerCase() === 'createtable' ? add : drop)(m[2]);
      else if (m[3] !== undefined) {
        const from = /oldTableName="([^"]+)"/.exec(m[3])?.[1];
        const to = /newTableName="([^"]+)"/.exec(m[3])?.[1];
        if (from) drop(from);
        if (to) add(to);
      } else if (m[4]) (m[4].toLowerCase() === 'create' ? add : drop)(m[5]);
      else if (m[6]) {
        drop(m[6]);
        add(m[7]);
      }
    }
  }
  return { live, dropped };
}

/** `info.version` + `paths` of the spec; `readRef` returns the text of a referenced path file. */
export function parseSpec(text, readRef) {
  const version = /^info:\s*\n(?:[ \t]+.*\n)*?[ \t]+version:\s*['"]?([\w.-]+)/m.exec(text)?.[1] ?? null;
  const paths = new Map();
  const lines = text.split(/\r?\n/);
  const methodsOf = (body, indent) =>
    [...body.matchAll(new RegExp(`^ {${indent}}(get|put|post|patch|delete|head|options):`, 'gm'))].map((m) => m[1].toUpperCase());
  for (let i = lines.findIndex((l) => /^paths:/.test(l)) + 1; i > 0 && i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    const key = /^ {2}['"]?(\/[^'":]*)['"]?:\s*$/.exec(lines[i])?.[1];
    if (!key) continue;
    const body = [];
    while (i + 1 < lines.length && !/^ {0,2}\S/.test(lines[i + 1])) body.push(lines[(i += 1)]);
    const block = body.join('\n');
    const ref = /^\s+\$ref:\s*['"]?([^'"#\s]+)/m.exec(block)?.[1];
    const refText = methodsOf(block, 4).length === 0 && ref ? readRef(ref) : null;
    paths.set(normalizeApiPath(key), new Set(refText ? methodsOf(refText, 0) : methodsOf(block, 4)));
  }
  return { version, paths };
}

/** A gitignored file (local config, scratch output) is documented on purpose but never committed. */
function gitIgnored(repos, cache, file) {
  if (!cache.has(file)) cache.set(file, askGitIgnored(repos, file));
  return cache.get(file);
}

function askGitIgnored(repos, file) {
  return repos.some((repo) => {
    if (!repo.dir) return false;
    try {
      execFileSync('git', ['-C', repo.dir, 'check-ignore', '-q', '--no-index', '--', file], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
}

function gitFiles(dir) {
  return execFileSync('git', ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0')
    .filter(Boolean);
}

/** Everything the rules look names up in, built once over all repositories. */
export function buildIndex(repos, { tablePrefix = 'hs_', openapiFile = 'hotstox_api.yaml' } = {}) {
  const ignoredCache = new Map();
  const index = {
    isIgnored: (file) => gitIgnored(repos, ignoredCache, file),
    names: new Set(repos.map((r) => r.name)),
    files: new Map(),
    suffixes: new Set(),
    topDirs: new Set(),
    words: new Set(),
    spec: null,
    changesets: new Set(),
    tables: { live: new Set(), dropped: new Set() },
    java: new Set(),
    node: new Set(),
    workflowJava: new Set(),
    tablePrefix,
  };
  const changelogs = [];
  for (const repo of repos) {
    const files = repo.files ?? gitFiles(repo.dir);
    const all = new Set();
    for (const file of files) {
      const parts = file.split('/');
      if (parts.length > 1) index.topDirs.add(parts[0]);
      for (let i = 1; i <= parts.length; i += 1) all.add(parts.slice(0, i).join('/'));
      for (let i = 0; i < parts.length; i += 1) {
        for (let j = i + 1; j <= parts.length; j += 1) index.suffixes.add(parts.slice(i, j).join('/'));
      }
    }
    index.files.set(repo.name, all);
    const read = repo.read ?? ((file) => readFileSync(path.join(repo.dir, file), 'utf8'));
    for (const file of files) {
      const base = path.posix.basename(file);
      const isPin = /^(\.nvmrc|\.tool-versions|Dockerfile)$/.test(base);
      if (GENERATED.test(file) || !(CODE.test(file) || isPin)) continue;
      if (repo.dir && (!existsSync(path.join(repo.dir, file)) || statSync(path.join(repo.dir, file)).size > MAX_FILE_BYTES)) continue;
      const raw = read(file);
      if (isPin || base === 'pom.xml') collectRuntimes(index, base, raw);
      if (file.startsWith('.github/workflows/')) {
        for (const m of raw.matchAll(/java-version:\s*['"]?(\d+)/g)) index.workflowJava.add(Number(m[1]));
      }
      if (base === openapiFile) {
        const dir = path.posix.dirname(file);
        index.spec = parseSpec(raw, (ref) => {
          const target = path.posix.normalize(path.posix.join(dir, ref));
          return all.has(target) ? read(target) : null;
        });
      }
      const change = /(?:^|\/)db\/.*?(\d{4})_[^/]*\.(?:xml|sql|ya?ml)$/.exec(file);
      if (change) {
        index.changesets.add(change[1]);
        changelogs.push([change[1], raw]);
      }
      const words = stripComments(file, raw).match(/[A-Za-z_$][\w$]*/g) ?? [];
      for (const word of words) index.words.add(word);
      index.words.add(base.replace(/\.\w+$/, ''));
    }
  }
  changelogs.sort((a, b) => a[0].localeCompare(b[0]));
  index.tables = replayTables(changelogs.map(([, text]) => text), tablePrefix);
  return index;
}

function collectRuntimes(index, base, raw) {
  const add = (set, regex) => {
    for (const m of raw.matchAll(regex)) set.add(Number(m[1]));
  };
  if (base === 'pom.xml') add(index.java, /<(?:java\.version|maven\.compiler\.(?:release|source|target))>(\d+)</g);
  if (base === '.nvmrc') add(index.node, /^v?(\d+)/g);
  if (base === '.tool-versions') {
    add(index.java, /^java\s+\D*(\d+)/gm);
    add(index.node, /^node(?:js)?\s+(\d+)/gm);
  }
  if (base === 'Dockerfile') {
    add(index.java, /^FROM\s+\S*(?:jdk|jre|temurin|java)\S*?:(\d+)/gim);
    add(index.node, /^(?:FROM\s+\S*node:|ARG\s+NODE_VERSION=)(\d+)/gim);
  }
}

/** The author's own words: a name like `docs/legacy.md` or a link target must not read as "legacy". */
function wording(text) {
  return text.replace(/`[^`]*`/g, '``').replace(/\]\([^)]*\)/g, ']').replace(/\s+/g, ' ');
}

/** Prose lines of a Markdown text (fenced blocks skipped) with the wording around them. */
export function proseLines(markdown) {
  const lines = markdown.split(/\r?\n/);
  const prose = [];
  let fence = null;
  lines.forEach((text, i) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(text)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return;
    }
    if (fence) return;
    prose.push({ line: i + 1, text });
  });
  // A sentence wraps over several lines: judge history on the neighbours too, but a table row stands alone.
  const joinable = (l) => l && l.text.trim() !== '' && !/^\s*(\||#)/.test(l.text);
  let inList = false;
  return prose.map((entry, i) => {
    if (!joinable(entry) || /^\s*([-*]|\d+\.)\s/.test(entry.text)) inList = false;
    inList ||= joinable(entry) && HISTORY_LIST.test(wording(entry.text));
    const near = [entry.text];
    if (joinable(entry)) {
      const prev = prose[i - 1];
      const next = prose[i + 1];
      if (joinable(prev) && prev.line === entry.line - 1 && !/^\s*([-*]|\d+\.)\s/.test(entry.text)) near.unshift(prev.text);
      if (joinable(next) && next.line === entry.line + 1 && !/^\s*([-*]|\d+\.)\s/.test(next.text)) near.push(next.text);
    }
    const ignored = IGNORE.test(entry.text) || IGNORE.test(lines[entry.line - 2] ?? '');
    return { ...entry, context: near.join(' '), ignored, history: inList || HISTORY.test(wording(near.join(' '))) };
  });
}

const CHECKED = 'ok';
const UNKNOWN = 'unchecked';

function pathExists(index, doc, token) {
  const clean = token.replace(/\/$/, '');
  const fromDoc = path.posix.normalize(path.posix.join(path.posix.dirname(doc.path), clean));
  const own = index.files.get(doc.repo);
  if (/[*?]/.test(clean)) {
    const pattern = globToRegExp(`**/${clean}`);
    for (const candidate of index.suffixes) if (pattern.test(candidate)) return true;
    return false;
  }
  if (fromDoc.startsWith('../')) return true; // outside the checkout: a local layout, not judged
  if (own.has(fromDoc) || index.suffixes.has(clean)) return true;
  // `module/ClassName` without the extension is a common shorthand.
  return ['.java', '.ts', '.js', '.svelte', '.md'].some((ext) => index.suffixes.has(clean + ext));
}

export function checkPath(index, doc, raw) {
  const token = raw.replace(/[:#].*$/, '').replace(/^\.\//, '').replace(/[.,]$/, '');
  if (!token.includes('/') || /^[/~@$!-]|:\/\//.test(raw) || PLACEHOLDER.test(token) || /\s/.test(token)) return null;
  const [first, ...rest] = token.split('/');
  const repoPrefixed = index.names.has(first);
  const relative = first === '..';
  const wellKnown = index.topDirs.has(first) && (token.endsWith('/') || FILE_EXT.test(token) || rest.length > 1);
  if (!repoPrefixed && !relative && !wellKnown && !FILE_EXT.test(token)) return null;
  if (/(^|\/)(target|node_modules|build|dist|coverage|worktrees|\.svelte-kit)(\/|$)/.test(token)) return null;
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}$/i.test(first) && !index.topDirs.has(first)) return null; // host/path
  if (repoPrefixed) {
    const files = index.files.get(first);
    const inner = rest.join('/').replace(/\/$/, '');
    // A repository may contain a directory of its own name, so fall through to the normal lookup.
    // `repo/build.yml` is a common shorthand for a file somewhere in that repository.
    if (inner === '' || files.has(inner) || [...files].some((f) => f.endsWith(`/${inner}`))) return CHECKED;
  }
  if (pathExists(index, doc, token)) return CHECKED;
  if (repoPrefixed && /[*?]/.test(token) && pathExists(index, doc, rest.join('/'))) return CHECKED;
  // A repository called `docs` shares its name with a directory of many others: `docs/x.md` proves nothing then.
  if (!index.complete && (!repoPrefixed || COMMON_DIR.test(first))) return UNKNOWN;
  if (index.isIgnored(token)) return null;
  return { kind: 'path', token, reason: 'no such file or directory' };
}

export function checkClass(index, raw) {
  if (PLACEHOLDER.test(raw.replace(/\(.*$/, ''))) return null;
  const m = /^@?([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)(?:[.#][\w.#]+)?(?:\(.*\))?(?:\.java)?$/.exec(raw);
  if (!m) return null;
  const name = m[1];
  const variants = [name, name.replace(/Dto$/, ''), name.replace(/Dto$/, '') + 'Dto'];
  if (variants.some((v) => index.words.has(v))) return CHECKED;
  // Only names that follow this code base's own naming can be told apart from third-party types.
  if (!/(Dto|Service|Controller|Repository|Scheduler|Job|Facade|Adapter|Listener|Enricher|Mapper|Catalog|Config|Configuration|Properties|Runner|Filter|Provider|Client|Resolver|Calculator|Aggregator|Entity|Test|IT|Modal|Card|Panel|Dialog)$/.test(name)) {
    return UNKNOWN;
  }
  if (/^(Spring|Mock|Rest|Web|Jdbc|Jpa|Object|Security|Transactional|Application|Json)/.test(name)) return UNKNOWN;
  return index.complete ? { kind: 'class', token: name, reason: 'not found in the code' } : UNKNOWN;
}

export function checkTables(index, raw) {
  if (!index.tablePrefix) return [];
  const results = [];
  for (const m of raw.matchAll(new RegExp(`(?<![\\w.])${index.tablePrefix}[a-z0-9_]+(\\*)?`, 'g'))) {
    const name = m[0].replace(/\*$/, '');
    if (index.tables.live.size === 0) results.push(UNKNOWN);
    else if (m[1] || name.endsWith('_')) {
      const hit = [...index.tables.live].some((t) => t.startsWith(name));
      results.push(hit ? CHECKED : { kind: 'table', token: m[0], reason: 'no table with this prefix' });
    } else if (index.tables.live.has(name)) results.push(CHECKED);
    else if (index.tables.dropped.has(name)) results.push({ kind: 'table', token: name, reason: 'dropped by a changelog' });
    // Indexes and constraints share the prefix, so a name used in the code is fine.
    else if (index.words.has(name)) results.push(CHECKED);
    else results.push({ kind: 'table', token: name, reason: 'not in any changelog' });
  }
  return results;
}

const METHODS = 'GET|PUT|POST|PATCH|DELETE';

export function checkApi(index, raw) {
  const m = new RegExp(`^((?:${METHODS})(?:\\s*[/,|·]\\s*(?:${METHODS}))*)\\s+(/\\S*)$`).exec(raw);
  const bare = !m && /^\/(?:me|admin)\/\S+$/.test(raw);
  if (!m && !bare) return null;
  const target = m ? m[2] : raw;
  if (/^\/(api|auth|actuator|realms)\//.test(target) || /\.\.\.|…|[<>[\]]|\{[^}]*[,|][^}]*\}/.test(target)) return null;
  if (!index.spec) return UNKNOWN;
  const wanted = normalizeApiPath(target);
  const known = [...index.spec.paths.keys()];
  const first = wanted.split('/')[1];
  if (/\{\}[^/]|[^/]\{\}/.test(wanted)) return null; // `/x/{a,b}` or `/x{y}`: shorthand
  if (!known.some((p) => p.split('/')[1] === first)) return UNKNOWN; // another API
  if (wanted.includes('*')) {
    const prefix = wanted.replace(/\/?\*.*$/, '');
    return known.some((p) => p.startsWith(prefix)) ? CHECKED : { kind: 'api', token: target, reason: 'no path with this prefix' };
  }
  const methods = index.spec.paths.get(wanted) ?? matchTemplate(index.spec.paths, wanted);
  if (!m) {
    if (methods || known.some((p) => p.startsWith(`${wanted}/`))) return CHECKED;
    // Frontend routes share the namespace: `/admin/jobs` may be a page.
    if ([...index.suffixes].some((s) => s.endsWith(`routes${target.replace(/[?#].*$/, '')}`))) return CHECKED;
    return { kind: 'api', token: target, reason: 'path is not in the API spec' };
  }
  if (!methods) return { kind: 'api', token: raw, reason: 'path is not in the API spec' };
  const missing = m[1].match(new RegExp(METHODS, 'g')).filter((method) => methods.size > 0 && !methods.has(method));
  return missing.length ? { kind: 'api', token: raw, reason: `the spec has no ${missing.join('/')} here` } : CHECKED;
}

/** A concrete example such as `/stocks/AAPL/news` matches `/stocks/{}/news`. */
function matchTemplate(paths, wanted) {
  const parts = wanted.split('/');
  for (const [known, methods] of paths) {
    const template = known.split('/');
    if (template.length === parts.length && template.every((t, i) => t === parts[i] || (t === '{}' && /[A-Z0-9]/.test(parts[i])))) return methods;
  }
  return null;
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** Spec version: a version from the future is always wrong, an older one only where the text claims it is current. */
export function checkApiVersion(index, entry) {
  if (!index.spec?.version) return [];
  const results = [];
  const pattern = /(?:\bAPI(?: contract)?|\binternal-apis|\bcontract(?: major)?|\bVertrag|\binfo\.version)`?\s*[:=(]?\s*[`*v^@]*(\d+\.\d+\.\d+)\b/gi;
  for (const m of entry.text.matchAll(pattern)) {
    const order = compareVersions(m[1], index.spec.version);
    if (order === 0) results.push(CHECKED);
    else if (order > 0) results.push({ kind: 'version', token: m[1], reason: `newer than the API spec (${index.spec.version})` });
    else if (/\b(current(ly)?|latest|aktuell\w*|derzeit|now (at|on)|serves)\b[^.;\d]{0,25}$/i.test(entry.text.slice(0, m.index)) || /^`?\s*\((current|latest|aktuell)/i.test(entry.text.slice(m.index + m[0].length))) {
      results.push({ kind: 'version', token: m[1], reason: `the API spec is at ${index.spec.version}` });
    }
  }
  return results;
}

export function checkRuntimes(index, entry) {
  const results = [];
  for (const [regex, pins, name] of [
    [/\b(?:Java|JDK)[ -](\d{1,2})\b(?!\.?\d|\+|\s*(?:->|→|to \d))/g, index.java, 'Java'],
    [/\bNode(?:\.js)?[ -]v?(\d{1,2})\b(?!\.?\d|\+|\s*(?:->|→|to \d))/g, index.node, 'Node'],
  ]) {
    for (const m of entry.text.matchAll(regex)) {
      const major = Number(m[1]);
      if (pins.size === 0) results.push(UNKNOWN);
      else if (pins.has(major)) results.push(CHECKED);
      // A tool in CI may need its own JDK; accepted when a workflow really pins it and the text says so.
      else if (name === 'Java' && index.workflowJava.has(major) && /\.ya?ml|generator/i.test(entry.context)) results.push(CHECKED);
      else results.push({ kind: 'runtime', token: m[0], reason: `pinned: ${name} ${[...pins].sort().join(', ')}` });
    }
  }
  return results;
}

export function checkChangesets(index, entry) {
  const results = [];
  const lead = /\b(?:Liquibase|changesets?|changelogs?|migrations?)\s+((?:[`*]*\d{4}\b[`*]*(?:\s*(?:[/,+–-]|and|und)\s*)?)+)/gi;
  for (const m of entry.text.matchAll(lead)) {
    for (const [number] of m[1].matchAll(/\d{4}/g)) {
      if (index.changesets.size === 0) results.push(UNKNOWN);
      else if (index.changesets.has(number)) results.push(CHECKED);
      else if (!/^20[2-9]\d$/.test(number)) results.push({ kind: 'changeset', token: number, reason: 'no changelog file with this number' });
    }
  }
  return results;
}

/** All findings of one document plus the number of names that were looked up or could not be. */
export function checkDocument(index, doc, markdown, { history = true } = {}) {
  const findings = [];
  const seen = new Set();
  let checked = 0;
  let unchecked = 0;
  let historical = 0;
  const take = (entry, result) => {
    if (!result) return;
    if (result === UNKNOWN) unchecked += 1;
    else {
      checked += 1;
      if (result === CHECKED) return;
      // The API version rule reads its own wording; every other miss in a text about the past is history.
      if (entry.ignored || (history && entry.history && result.kind !== 'version')) {
        historical += 1;
        return;
      }
      const key = `${entry.line}|${result.kind}|${result.token}`;
      if (!seen.has(key)) findings.push({ doc: doc.path, line: entry.line, ...result });
      seen.add(key);
    }
  };
  for (const entry of proseLines(markdown)) {
    for (const [, token] of entry.text.matchAll(/(?<!`)`([^`]+)`(?!`)/g)) {
      const raw = token.trim();
      for (const result of checkTables(index, raw)) take(entry, result);
      const api = checkApi(index, raw);
      if (api) {
        take(entry, api);
        continue;
      }
      take(entry, checkClass(index, raw));
      if (/\s/.test(raw)) {
        // A command such as `bash scripts/x.sh`: only its script-like words are paths.
        for (const word of raw.split(/\s+/)) if (/^[\w.-]+(\/[\w.-]+)+$/.test(word) && FILE_EXT.test(word)) take(entry, checkPath(index, doc, word));
      } else take(entry, checkPath(index, doc, raw));
    }
    for (const result of [...checkApiVersion(index, entry), ...checkRuntimes(index, entry), ...checkChangesets(index, entry)]) take(entry, result);
  }
  return { findings, checked, unchecked, historical };
}

const LABEL = {
  path: 'Path',
  class: 'Class',
  table: 'Table',
  api: 'API path',
  version: 'API version',
  runtime: 'Java/Node major',
  changeset: 'Changeset',
};

export function renderSummary({ source, docs, checked, unchecked, historical, findings, missingRepos }) {
  const out = [`## Documentation drift: ${findings.length} finding${findings.length === 1 ? '' : 's'}`, ''];
  out.push(`${docs} Markdown files in \`${source}\`, ${checked} names looked up, ${historical} misses skipped as history, ${unchecked} not checkable.`, '');
  if (missingRepos.length) {
    out.push(`> **Partial check.** No read access to: ${missingRepos.map((r) => `\`${r}\``).join(', ')}. Names that may live there are not judged.`, '');
  }
  if (findings.length) {
    const counts = new Map();
    for (const f of findings) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
    out.push([...counts].map(([kind, n]) => `${LABEL[kind]}: ${n}`).join(' · '), '');
    out.push('| Where | Kind | Name | Problem |', '|---|---|---|---|');
    for (const f of findings.slice(0, 500)) {
      out.push(`| ${f.doc}:${f.line} | ${LABEL[f.kind]} | \`${f.token.replace(/\|/g, '\\|')}\` | ${f.reason} |`);
    }
    if (findings.length > 500) out.push('', `… and ${findings.length - 500} more.`);
    out.push('', 'False alarm? Put `<!-- doc-drift: ignore -->` on the line or the line above.');
  }
  return `${out.join('\n')}\n`;
}

export function run(env = process.env) {
  const source = { name: env.SOURCE_NAME || path.basename(path.resolve(env.SOURCE_DIR || '.')), dir: path.resolve(env.SOURCE_DIR || '.') };
  const relatedDir = env.RELATED_DIR;
  const related = relatedDir && existsSync(relatedDir)
    ? readdirSync(relatedDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name !== source.name && existsSync(path.join(relatedDir, e.name, '.git')))
        .map((e) => ({ name: e.name, dir: path.join(relatedDir, e.name) }))
    : [];
  const list = (text) => (text ?? '').split(/[\s,]+/).filter(Boolean);
  const present = new Set([source.name, ...related.map((r) => r.name)]);
  const missingRepos = list(env.EXPECTED_REPOS).filter((name) => !present.has(name));
  const index = buildIndex([source, ...related], { tablePrefix: env.TABLE_PREFIX ?? 'hs_', openapiFile: env.OPENAPI_FILE || 'hotstox_api.yaml' });
  index.complete = missingRepos.length === 0;

  const exclude = [...DEFAULT_EXCLUDE, ...list(env.EXCLUDE)].map(globToRegExp);
  const docs = gitFiles(source.dir).filter((f) => /\.md$/i.test(f) && existsSync(path.join(source.dir, f)) && !exclude.some((re) => re.test(f)));
  const total = { source: source.name, docs: docs.length, checked: 0, unchecked: 0, historical: 0, findings: [], missingRepos };
  for (const file of docs) {
    const result = checkDocument(index, { repo: source.name, path: file }, readFileSync(path.join(source.dir, file), 'utf8'));
    total.checked += result.checked;
    total.unchecked += result.unchecked;
    total.historical += result.historical;
    total.findings.push(...result.findings);
  }
  return total;
}

function main() {
  const total = run();
  const summary = renderSummary(total);
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `findings=${total.findings.length}\n`);
  if (total.findings.length) {
    const failing = process.env.FAIL_ON_FINDINGS === 'true';
    console.log(`::${failing ? 'error' : 'warning'}::Documentation drift: ${total.findings.length} finding(s), see the job summary.`);
    if (failing) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
