import { register } from "node:module";

// The backend imports its own files without an extension (the bundler does the rest), which Node's loader refuses.
// This hook adds ".ts" to relative imports that have none, for the tests only.
register("./ts-resolver.mjs", import.meta.url);
