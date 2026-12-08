// @ts-check

/**
 * @typedef {'error' | 'warning'} Severity
 * @typedef {{ tool: string, rule: string, severity: Severity, message: string }} Problem
 * @typedef {{ maxDescription?: number }} LintOptions
 * @typedef {{ tools: number, problems: Problem[], counts: { error: number, warning: number } }} LintResult
 */

/** Every rule, its severity and a one-line reason. The README table is generated from the same text. */
export const RULES = /** @type {const} */ ({
  'tool-not-object': { severity: 'error', why: 'Each entry in "tools" must be an object.' },
  'name-missing': { severity: 'error', why: 'Every tool needs a non-empty string name.' },
  'name-invalid': {
    severity: 'error',
    why: 'MCP tool names should be 1-128 characters of A-Z, a-z, 0-9, underscore, hyphen and dot.',
  },
  'name-duplicate': { severity: 'error', why: 'Tool names must be unique within a server.' },
  'name-llm-unsafe': {
    severity: 'warning',
    why: 'LLM APIs such as Anthropic\'s and OpenAI\'s accept only 1-64 characters of A-Z, a-z, 0-9, underscore and hyphen, so some clients rename or drop the tool.',
  },
  'title-missing': {
    severity: 'warning',
    why: 'Add "title" (or annotations.title): clients show it to people instead of the raw tool name.',
  },
  'description-missing': { severity: 'warning', why: 'The model decides when to call a tool from its description.' },
  'description-short': { severity: 'warning', why: 'A very short description rarely tells the model when to use the tool.' },
  'description-long': { severity: 'warning', why: 'Every description is sent with every request, so long ones cost context.' },
  'description-mentions-tool': {
    severity: 'warning',
    why: 'Descriptions should stand alone: a client may expose only some tools, and reviewers flag cross-tool instructions.',
  },
  'description-instructions': {
    severity: 'warning',
    why: 'Instruction-like text aimed at the model (for example "ignore previous instructions") is treated as tool poisoning.',
  },
  'annotations-missing': {
    severity: 'warning',
    why: 'Annotations tell clients which tools only read and which change things. Connector directories ask for them.',
  },
  'annotations-invalid': { severity: 'error', why: 'Annotations must be an object whose hints are true or false.' },
  'annotations-hints-missing': {
    severity: 'warning',
    why: 'Set readOnlyHint (true when the tool only reads) or destructiveHint, so clients know whether to ask first.',
  },
  'annotations-conflict': { severity: 'error', why: 'A tool cannot be both read-only and destructive.' },
  'input-schema-missing': {
    severity: 'error',
    why: 'Every tool needs an inputSchema object. Use {"type":"object"} for tools without arguments.',
  },
  'input-schema-type': { severity: 'error', why: 'inputSchema.type must be "object".' },
  'input-schema-invalid': { severity: 'error', why: 'properties must be an object and required an array of names.' },
  'required-unknown': { severity: 'error', why: 'Every name in "required" must be defined in "properties".' },
  'property-invalid': { severity: 'error', why: 'Each property must be a JSON Schema object.' },
  'property-type-missing': {
    severity: 'warning',
    why: 'Without a type (or enum, const, anyOf, oneOf, allOf, $ref) models guess the shape of the argument.',
  },
  'property-description-missing': {
    severity: 'warning',
    why: 'Models fill arguments much better when each one is described.',
  },
  'output-schema-type': {
    severity: 'error',
    why: 'outputSchema must have type "object", because structuredContent is always an object.',
  },
});

/** @typedef {keyof typeof RULES} RuleId */

const MCP_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const LLM_SAFE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];
const TYPE_KEYS = ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', '$ref'];
const RISKY_PHRASES = [
  /\bignore (?:all |any )?(?:previous|prior|above|earlier|other) (?:instructions|prompts|messages)\b/i,
  /\bdo not (?:tell|inform|mention|reveal|show)\b[^.]{0,40}\b(?:user|human)s?\b/i,
  /\bsystem prompt\b/i,
  /\b(?:always|must) (?:call|use|invoke|run) this tool\b/i,
  /<\/?(?:important|instructions?|system)>/i,
];

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {string} s */
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Only identifier-like names (snake_case, kebab-case, dotted or camelCase) are looked for inside
 * other descriptions. Plain words such as "search" would match ordinary prose.
 * @param {string} name
 */
function looksLikeIdentifier(name) {
  return name.length >= 4 && (/[_.-]/.test(name) || /[a-z][A-Z]/.test(name));
}

/**
 * Lint the "tools" array of an MCP tools/list result.
 * @param {unknown[]} tools
 * @param {LintOptions} [options]
 * @returns {LintResult}
 */
export function lintTools(tools, options = {}) {
  if (!Array.isArray(tools)) throw new TypeError('lintTools expects an array of tools');
  const maxDescription = options.maxDescription ?? 1024;

  /** @type {Problem[]} */
  const problems = [];
  /** @param {string} tool @param {RuleId} rule @param {string} message */
  const add = (tool, rule, message) => problems.push({ tool, rule, severity: RULES[rule].severity, message });

  const names = tools.map((t) => (isObject(t) && typeof t.name === 'string' ? t.name : ''));
  const identifierNames = [...new Set(names)].filter(looksLikeIdentifier);
  /** @type {Map<string, number>} */
  const nameCount = new Map();
  for (const n of names) if (n) nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
  /** @type {Map<string, number>} */
  const firstIndex = new Map();

  tools.forEach((tool, i) => {
    const shared = (nameCount.get(names[i]) ?? 0) > 1;
    const label = names[i] ? (shared ? `${names[i]} (#${i + 1})` : names[i]) : `#${i + 1}`;
    if (!isObject(tool)) {
      add(label, 'tool-not-object', RULES['tool-not-object'].why);
      return;
    }

    // name
    const name = names[i];
    if (!name) {
      add(label, 'name-missing', RULES['name-missing'].why);
    } else {
      if (!MCP_NAME.test(name)) {
        add(label, 'name-invalid', `"${name}": ${RULES['name-invalid'].why}`);
      } else if (!LLM_SAFE_NAME.test(name)) {
        add(label, 'name-llm-unsafe', `"${name}": ${RULES['name-llm-unsafe'].why}`);
      }
      const first = firstIndex.get(name);
      if (first !== undefined) {
        add(label, 'name-duplicate', `Tool #${first + 1} already uses the name "${name}".`);
      } else {
        firstIndex.set(name, i);
      }
    }

    // title
    const annotations = tool.annotations;
    const title =
      (typeof tool.title === 'string' && tool.title.trim()) ||
      (isObject(annotations) && typeof annotations.title === 'string' && annotations.title.trim()) ||
      '';
    if (!title) add(label, 'title-missing', RULES['title-missing'].why);

    // description
    const description = typeof tool.description === 'string' ? tool.description.trim() : '';
    if (!description) {
      add(label, 'description-missing', 'Add a description. ' + RULES['description-missing'].why);
    } else {
      if (description.length < 20) {
        add(label, 'description-short', `Only ${description.length} characters. ${RULES['description-short'].why}`);
      }
      if (description.length > maxDescription) {
        add(
          label,
          'description-long',
          `${description.length} characters (limit ${maxDescription}). ${RULES['description-long'].why}`,
        );
      }
      for (const other of identifierNames) {
        if (other === name) continue;
        const re = new RegExp(`(?:^|[^A-Za-z0-9_.-])${escapeRegExp(other)}(?:$|[^A-Za-z0-9_-])`);
        if (re.test(description)) {
          add(label, 'description-mentions-tool', `Mentions "${other}". ${RULES['description-mentions-tool'].why}`);
        }
      }
      if (RISKY_PHRASES.some((re) => re.test(description))) {
        add(label, 'description-instructions', RULES['description-instructions'].why);
      }
    }

    // annotations
    if (annotations === undefined || annotations === null) {
      add(label, 'annotations-missing', RULES['annotations-missing'].why);
    } else if (!isObject(annotations)) {
      add(label, 'annotations-invalid', '"annotations" must be an object.');
    } else {
      for (const hint of HINTS) {
        if (hint in annotations && typeof annotations[hint] !== 'boolean') {
          add(label, 'annotations-invalid', `annotations.${hint} must be true or false.`);
        }
      }
      if (typeof annotations.readOnlyHint !== 'boolean' && typeof annotations.destructiveHint !== 'boolean') {
        add(label, 'annotations-hints-missing', RULES['annotations-hints-missing'].why);
      }
      if (annotations.readOnlyHint === true && annotations.destructiveHint === true) {
        add(label, 'annotations-conflict', 'readOnlyHint and destructiveHint are both true. ' + RULES['annotations-conflict'].why);
      }
    }

    // inputSchema
    const schema = tool.inputSchema;
    if (!isObject(schema)) {
      add(label, 'input-schema-missing', RULES['input-schema-missing'].why);
    } else {
      if (schema.type !== 'object') {
        add(label, 'input-schema-type', `inputSchema.type is ${JSON.stringify(schema.type)}; it must be "object".`);
      }
      /** @type {Record<string, unknown>} */
      let props = {};
      if (schema.properties !== undefined) {
        if (isObject(schema.properties)) props = schema.properties;
        else add(label, 'input-schema-invalid', 'inputSchema.properties must be an object.');
      }
      if (schema.required !== undefined) {
        if (!Array.isArray(schema.required)) {
          add(label, 'input-schema-invalid', 'inputSchema.required must be an array of property names.');
        } else {
          for (const key of schema.required) {
            if (typeof key !== 'string' || !Object.hasOwn(props, key)) {
              add(label, 'required-unknown', `"${String(key)}" is required but not defined in inputSchema.properties.`);
            }
          }
        }
      }
      for (const [key, prop] of Object.entries(props)) {
        if (!isObject(prop)) {
          if (prop !== true) add(label, 'property-invalid', `Property "${key}" must be a schema object.`);
          continue;
        }
        if (!TYPE_KEYS.some((k) => k in prop)) {
          add(label, 'property-type-missing', `Property "${key}" has no type. ${RULES['property-type-missing'].why}`);
        }
        if (typeof prop.description !== 'string' || !prop.description.trim()) {
          add(
            label,
            'property-description-missing',
            `Property "${key}" has no description. ${RULES['property-description-missing'].why}`,
          );
        }
      }
    }

    // outputSchema
    if (tool.outputSchema !== undefined) {
      const out = tool.outputSchema;
      if (!isObject(out) || out.type !== 'object') {
        add(label, 'output-schema-type', RULES['output-schema-type'].why);
      }
    }
  });

  const error = problems.filter((p) => p.severity === 'error').length;
  return { tools: tools.length, problems, counts: { error, warning: problems.length - error } };
}
