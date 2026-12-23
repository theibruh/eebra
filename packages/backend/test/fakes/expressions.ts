
// A small DynamoDB expression engine for the tests: conditions, key conditions, updates and projections.
// It is deliberately as strict as the real service about the mistakes that only show up live:
// reserved words used bare, placeholders that are never used, placeholders that are missing, and
// two changes to one attribute in the same update.

export type Item = Record<string, unknown>;

// The reserved words the app is likely to run into. The real list is longer; any word here used bare is refused.
const RESERVED = new Set(
  (
    "ABORT ABSOLUTE ACTION ADD AFTER AGENT ALL ALLOCATE ALTER AND ANY ARE ARRAY AS ASC ASSERTION AT AUTHORIZATION " +
    "AVG BEFORE BEGIN BETWEEN BIGINT BINARY BIT BLOB BOOLEAN BOTH BREADTH BUCKET BY BYTE CALL CASE CAST CATALOG " +
    "CHAR CHARACTER CHECK CLASS CLOB CLOSE CLUSTER COLLATE COLLATION COLUMN COMMENT COMMIT COMPACT CONDITION " +
    "CONNECT CONNECTION CONSTRAINT CONSTRAINTS CONSTRUCTOR CONSUMED CONTAINS CONTINUE CONVERT COPY COUNT CREATE " +
    "CROSS CUBE CURRENT CURSOR CYCLE DATA DATABASE DATE DATETIME DAY DEALLOCATE DEC DECIMAL DECLARE DEFAULT " +
    "DEFERRABLE DEFERRED DEFINE DEFINED DEFINITION DELETE DELIMITED DEPTH DEREF DESC DESCRIBE DESCRIPTOR " +
    "DETERMINISTIC DIAGNOSTICS DIRECTORIES DISABLE DISCONNECT DISTINCT DISTRIBUTE DO DOMAIN DOUBLE DROP DUMP " +
    "DURATION DYNAMIC EACH ELEMENT ELSE ELSEIF EMPTY ENABLE END EQUAL EQUALS ERROR ESCAPE ESCAPED EVAL " +
    "EVALUATE EXCEEDED EXCEPT EXCEPTION EXCEPTIONS EXCLUSIVE EXEC EXECUTE EXISTS EXIT EXPLAIN EXPLODE EXPORT " +
    "EXPRESSION EXTENDED EXTERNAL EXTRACT FAIL FALSE FAMILY FETCH FIELDS FILE FILTER FILTERING FINAL FINISH " +
    "FIRST FIXED FLATTERN FLOAT FOR FORCE FOREIGN FORMAT FORWARD FOUND FREE FROM FULL FUNCTION FUNCTIONS " +
    "GENERAL GENERATE GET GLOB GLOBAL GO GOTO GRANT GREATER GROUP GROUPING HANDLER HASH HAVE HAVING HEAP HIDDEN " +
    "HOLD HOUR IDENTIFIED IDENTITY IF IGNORE IMMEDIATE IMPORT IN INCLUDING INCLUSIVE INCREMENT INCREMENTAL " +
    "INDEX INDEXED INDEXES INDICATOR INFINITE INITIALLY INLINE INNER INNTER INOUT INPUT INSENSITIVE INSERT " +
    "INSTEAD INT INTEGER INTERSECT INTERVAL INTO INVALIDATE IS ISOLATION ITEM ITEMS ITERATE JOIN KEY KEYS LAG " +
    "LANGUAGE LARGE LAST LATERAL LEAD LEADING LEAVE LEFT LENGTH LESS LEVEL LIKE LIMIT LIMITED LINES LIST LOAD " +
    "LOCAL LOCALTIME LOCALTIMESTAMP LOCATION LOCATOR LOCK LOCKS LOG LOGED LONG LOOP LOWER MAP MATCH MATERIALIZED " +
    "MAX MAXLEN MEMBER MERGE METHOD METRICS MIN MINUS MINUTE MISSING MOD MODE MODIFIES MODIFY MODULE MONTH " +
    "MULTI MULTISET NAME NAMES NATIONAL NATURAL NCHAR NCLOB NEW NEXT NO NONE NOT NULL NULLIF NUMBER NUMERIC " +
    "OBJECT OF OFFLINE OFFSET OLD ON ONLINE ONLY OPAQUE OPEN OPERATOR OPTION OR ORDER ORDINALITY OTHER OTHERS " +
    "OUT OUTER OUTPUT OVER OVERLAPS OVERRIDE OWNER PAD PARALLEL PARAMETER PARAMETERS PARTIAL PARTITION " +
    "PARTITIONED PARTITIONS PATH PERCENT PERCENTILE PERMISSION PERMISSIONS PIPE PIPELINED PLAN POOL POSITION " +
    "PRECISION PREPARE PRESERVE PRIMARY PRIOR PRIVATE PRIVILEGES PROCEDURE PROCESSED PROJECT PROJECTION " +
    "PROPERTY PROVISIONING PUBLIC PUT QUERY QUIT QUORUM RAISE RANDOM RANGE RANK RAW READ READS REAL REBUILD " +
    "RECORD RECURSIVE REDUCE REF REFERENCE REFERENCES REFERENCING REGEXP REGION REINDEX RELATIVE RELEASE " +
    "REMAINDER RENAME REPEAT REPLACE REQUEST RESET RESIGNAL RESOURCE RESPONSE RESTORE RESTRICT RESULT RETURN " +
    "RETURNING RETURNS REVERSE REVOKE RIGHT ROLE ROLES ROLLBACK ROLLUP ROUTINE ROW ROWS RULE RULES SAMPLE " +
    "SATISFIES SAVE SAVEPOINT SCAN SCHEMA SCOPE SCROLL SEARCH SECOND SECTION SEGMENT SEGMENTS SELECT SELF " +
    "SEMI SENSITIVE SEPARATE SEQUENCE SERIALIZABLE SESSION SET SETS SHARD SHARE SHARED SHORT SHOW SIGNAL " +
    "SIMILAR SIZE SKEWED SMALLINT SNAPSHOT SOME SOURCE SPACE SPACES SPARSE SPECIFIC SPECIFICTYPE SPLIT SQL " +
    "SQLCODE SQLERROR SQLEXCEPTION SQLSTATE SQLWARNING START STATE STATIC STATUS STORAGE STORE STORED STREAM " +
    "STRING STRUCT STYLE SUB SUBMULTISET SUBPARTITION SUBSTRING SUBTYPE SUM SUPER SYMMETRIC SYNONYM SYSTEM " +
    "TABLE TABLESAMPLE TEMP TEMPORARY TERMINATED TEXT THAN THEN THROUGHPUT TIME TIMESTAMP TIMEZONE TINYINT TO " +
    "TOKEN TOTAL TOUCH TRAILING TRANSACTION TRANSFORM TRANSLATE TRANSLATION TREAT TRIGGER TRIM TRUE TRUNCATE " +
    "TTL TUPLE TYPE UNDER UNDO UNION UNIQUE UNIT UNKNOWN UNLOGGED UNNEST UNPROCESSED UNSIGNED UNTIL UPDATE " +
    "UPPER URL USAGE USE USER USERS USING UUID VACUUM VALUE VALUED VALUES VARCHAR VARIABLE VARIANCE VARINT " +
    "VARYING VIEW VIEWS VIRTUAL VOID WAIT WHEN WHENEVER WHERE WHILE WINDOW WITH WITHIN WITHOUT WORK WRAPPED " +
    "WRITE YEAR ZONE"
  ).split(" "),
);

// The service's refusal of a badly formed request. The app never catches it, so it surfaces as a 500 in a test.
export class ValidationException extends Error {
  override name = "ValidationException";
}

export function invalid(message: string): never {
  throw new ValidationException(message);
}

interface Token {
  kind: "id" | "name" | "value" | "op" | "open" | "close" | "comma";
  text: string;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const space = /^\s+/.exec(rest);
    if (space) {
      index += space[0].length;
      continue;
    }
    const name = /^#[A-Za-z0-9_]+/.exec(rest);
    if (name) {
      tokens.push({ kind: "name", text: name[0] });
      index += name[0].length;
      continue;
    }
    const value = /^:[A-Za-z0-9_]+/.exec(rest);
    if (value) {
      tokens.push({ kind: "value", text: value[0] });
      index += value[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
    if (id) {
      tokens.push({ kind: "id", text: id[0] });
      index += id[0].length;
      continue;
    }
    const op = /^(<>|<=|>=|=|<|>|\+|-)/.exec(rest);
    if (op) {
      tokens.push({ kind: "op", text: op[0] });
      index += op[0].length;
      continue;
    }
    if (rest[0] === "(") {
      tokens.push({ kind: "open", text: "(" });
    } else if (rest[0] === ")") {
      tokens.push({ kind: "close", text: ")" });
    } else if (rest[0] === ",") {
      tokens.push({ kind: "comma", text: "," });
    } else {
      invalid(`Syntax error; token: "${rest[0]}" in "${source}"`);
    }
    index += 1;
  }
  return tokens;
}

// Tracks which placeholders an expression used, so unused ones can be refused like the real service does
export class Placeholders {
  readonly usedNames = new Set<string>();
  readonly usedValues = new Set<string>();
  readonly names: Record<string, string> | undefined;
  readonly values: Record<string, unknown> | undefined;
  constructor(names: Record<string, string> | undefined, values: Record<string, unknown> | undefined) {
    this.names = names;
    this.values = values;
    if (names !== undefined && Object.keys(names).length === 0) {
      invalid("ExpressionAttributeNames must not be empty");
    }
    if (values !== undefined && Object.keys(values).length === 0) {
      invalid("ExpressionAttributeValues must not be empty");
    }
  }

  attribute(token: Token): string {
    if (token.kind === "name") {
      const real = this.names?.[token.text];
      if (real === undefined) invalid(`An expression attribute name used in the document path is not defined; attribute name: ${token.text}`);
      this.usedNames.add(token.text);
      return real;
    }
    if (token.kind !== "id") invalid(`Expected an attribute name, got ${token.text}`);
    if (RESERVED.has(token.text.toUpperCase())) {
      invalid(`Attribute name is a reserved keyword; reserved keyword: ${token.text}`);
    }
    return token.text;
  }

  value(token: Token): unknown {
    if (token.kind !== "value") invalid(`Expected a value placeholder, got ${token.text}`);
    if (!this.values || !(token.text in this.values)) {
      invalid(`An expression attribute value used in expression is not defined; attribute value: ${token.text}`);
    }
    this.usedValues.add(token.text);
    return this.values[token.text];
  }

  // Throws when the command supplied a placeholder that no expression used
  assertAllUsed(): void {
    for (const name of Object.keys(this.names ?? {})) {
      if (!this.usedNames.has(name)) invalid(`Value provided in ExpressionAttributeNames unused in expressions: keys: {${name}}`);
    }
    for (const value of Object.keys(this.values ?? {})) {
      if (!this.usedValues.has(value)) invalid(`Value provided in ExpressionAttributeValues unused in expressions: keys: {${value}}`);
    }
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function compare(left: unknown, operator: string, right: unknown): boolean {
  if (operator === "=") return left !== undefined && sameValue(left, right);
  // A missing attribute is never equal, so it is "not equal"
  if (operator === "<>") return left === undefined || !sameValue(left, right);
  if (left === undefined || right === undefined) return false;
  if (typeof left !== typeof right || (typeof left !== "string" && typeof left !== "number")) return false;
  const a = left as string | number;
  const b = right as string | number;
  if (operator === "<") return a < b;
  if (operator === "<=") return a <= b;
  if (operator === ">") return a > b;
  return a >= b;
}

function sizeOf(value: unknown): number | undefined {
  if (typeof value === "string" || Array.isArray(value)) return value.length;
  if (value !== null && typeof value === "object") return Object.keys(value).length;
  return undefined;
}

class Reader {
  position = 0;
  readonly tokens: Token[];
  readonly source: string;
  constructor(tokens: Token[], source: string) {
    this.tokens = tokens;
    this.source = source;
  }
  peek(): Token | undefined {
    return this.tokens[this.position];
  }
  next(): Token {
    const token = this.tokens[this.position];
    if (!token) invalid(`Unexpected end of expression: ${this.source}`);
    this.position += 1;
    return token;
  }
  isWord(word: string): boolean {
    const token = this.peek();
    return token?.kind === "id" && token.text.toUpperCase() === word;
  }
  expect(kind: Token["kind"]): Token {
    const token = this.next();
    if (token.kind !== kind) invalid(`Syntax error in ${this.source}: expected ${kind} but found ${token.text}`);
    return token;
  }
  atEnd(): boolean {
    return this.position >= this.tokens.length;
  }
}

// Evaluates a condition (or filter, or key condition) against an item. Every operand is read even when
// an earlier part already decided the answer, so unused placeholder checks see the whole expression.
export function evaluateCondition(source: string, item: Item | undefined, holders: Placeholders): boolean {
  const reader = new Reader(tokenize(source), source);
  const attributes = item ?? {};

  function readOperand(): unknown {
    const token = reader.next();
    if (token.kind === "value") return holders.value(token);
    if (token.kind === "id" && token.text === "size" && reader.peek()?.kind === "open") {
      reader.next();
      const target = holders.attribute(reader.next());
      reader.expect("close");
      return sizeOf(attributes[target]);
    }
    return attributes[holders.attribute(token)];
  }

  function parsePrimary(): boolean {
    const token = reader.peek();
    if (token?.kind === "open") {
      reader.next();
      const inner = parseOr();
      reader.expect("close");
      return inner;
    }
    if (token?.kind === "id") {
      const word = token.text.toLowerCase();
      if (word === "attribute_exists" || word === "attribute_not_exists") {
        reader.next();
        reader.expect("open");
        const target = holders.attribute(reader.next());
        reader.expect("close");
        const exists = item !== undefined && attributes[target] !== undefined;
        return word === "attribute_exists" ? exists : !exists;
      }
      if (word === "begins_with" || word === "contains") {
        reader.next();
        reader.expect("open");
        const subject = readOperand();
        reader.expect("comma");
        const needle = readOperand();
        reader.expect("close");
        // contains also looks for one element in a list, like DynamoDB
        if (word === "contains" && Array.isArray(subject)) return subject.includes(needle);
        if (typeof subject !== "string" || typeof needle !== "string") return false;
        return word === "begins_with" ? subject.startsWith(needle) : subject.includes(needle);
      }
    }
    const left = readOperand();
    if (reader.isWord("BETWEEN")) {
      reader.next();
      const low = readOperand();
      if (!reader.isWord("AND")) invalid(`Syntax error in ${source}: BETWEEN needs AND`);
      reader.next();
      const high = readOperand();
      return compare(left, ">=", low) && compare(left, "<=", high);
    }
    const operator = reader.expect("op");
    const right = readOperand();
    return compare(left, operator.text, right);
  }

  function parseNot(): boolean {
    if (reader.isWord("NOT")) {
      reader.next();
      return !parseNot();
    }
    return parsePrimary();
  }

  function parseAnd(): boolean {
    let result = parseNot();
    while (reader.isWord("AND")) {
      reader.next();
      const right = parseNot();
      result = result && right;
    }
    return result;
  }

  function parseOr(): boolean {
    let result = parseAnd();
    while (reader.isWord("OR")) {
      reader.next();
      const right = parseAnd();
      result = result || right;
    }
    return result;
  }

  const result = parseOr();
  if (!reader.atEnd()) invalid(`Syntax error in ${source}: unexpected ${reader.peek()?.text}`);
  return result;
}

// Applies SET, REMOVE and ADD to a copy of the item. The right hand sides read the item as it was before.
export function applyUpdate(source: string, before: Item | undefined, holders: Placeholders): Item {
  if (source.trim().length === 0) invalid("Invalid UpdateExpression: The expression can not be empty;");
  const reader = new Reader(tokenize(source), source);
  const original = before ?? {};
  const after: Item = structuredClone(original);
  const touched = new Set<string>();

  function touch(attribute: string): void {
    if (touched.has(attribute)) {
      invalid(`Invalid UpdateExpression: Two document paths overlap with each other; must remove or rewrite one of these paths; path one: [${attribute}]`);
    }
    touched.add(attribute);
  }

  function readTerm(): unknown {
    const token = reader.next();
    if (token.kind === "value") return holders.value(token);
    if (token.kind === "id" && token.text === "if_not_exists" && reader.peek()?.kind === "open") {
      reader.next();
      const target = holders.attribute(reader.next());
      reader.expect("comma");
      const fallback = readTerm();
      reader.expect("close");
      return original[target] !== undefined ? original[target] : fallback;
    }
    if (token.kind === "id" && token.text === "list_append" && reader.peek()?.kind === "open") {
      reader.next();
      const first = readTerm();
      reader.expect("comma");
      const second = readTerm();
      reader.expect("close");
      if (!Array.isArray(first) || !Array.isArray(second)) invalid("An operand in the update expression has an incorrect data type");
      return [...first, ...second];
    }
    return original[holders.attribute(token)];
  }

  const isSection = () => reader.isWord("SET") || reader.isWord("REMOVE") || reader.isWord("ADD") || reader.isWord("DELETE");
  if (!isSection()) invalid(`Invalid UpdateExpression: ${source}`);

  while (!reader.atEnd()) {
    const section = reader.next().text.toUpperCase();
    do {
      if (reader.peek()?.kind === "comma") reader.next();
      if (section === "SET") {
        const target = holders.attribute(reader.next());
        const equals = reader.expect("op");
        if (equals.text !== "=") invalid(`Invalid UpdateExpression: expected = in ${source}`);
        let result = readTerm();
        const arithmetic = reader.peek();
        if (arithmetic?.kind === "op" && (arithmetic.text === "+" || arithmetic.text === "-")) {
          reader.next();
          const other = readTerm();
          if (typeof result !== "number" || typeof other !== "number") invalid("An operand in the update expression has an incorrect data type");
          result = arithmetic.text === "+" ? result + other : result - other;
        }
        touch(target);
        if (result === undefined) invalid("The provided expression refers to an attribute that does not exist in the item");
        after[target] = result;
      } else if (section === "REMOVE") {
        const target = holders.attribute(reader.next());
        touch(target);
        delete after[target];
      } else if (section === "ADD") {
        const target = holders.attribute(reader.next());
        const amount = holders.value(reader.next());
        if (typeof amount !== "number") invalid("ADD is only supported here for numbers");
        touch(target);
        const current = original[target];
        if (current !== undefined && typeof current !== "number") invalid("An operand in the update expression has an incorrect data type");
        after[target] = ((current as number | undefined) ?? 0) + amount;
      } else {
        invalid("DELETE is not supported by this fake");
      }
    } while (reader.peek()?.kind === "comma");
    if (!reader.atEnd() && !isSection()) invalid(`Invalid UpdateExpression: unexpected ${reader.peek()?.text}`);
  }
  return after;
}

// Keeps only the projected attributes. Names may be aliases.
export function project(item: Item, expression: string | undefined, holders: Placeholders): Item {
  if (!expression) return item;
  const reader = new Reader(tokenize(expression), expression);
  const kept: Item = {};
  while (!reader.atEnd()) {
    const attribute = holders.attribute(reader.next());
    if (item[attribute] !== undefined) kept[attribute] = item[attribute];
    if (reader.peek()?.kind === "comma") reader.next();
  }
  return kept;
}

// The real client refuses undefined values (unless told to drop them), so the fake does too
export function assertNoUndefined(value: unknown, where: string): void {
  if (value === undefined) invalid(`Pass options.removeUndefinedValues=true to remove undefined values from map/array/set (${where})`);
  if (Array.isArray(value)) {
    value.forEach((entry) => assertNoUndefined(entry, where));
  } else if (value !== null && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) assertNoUndefined(entry, `${where}.${key}`);
  }
}
