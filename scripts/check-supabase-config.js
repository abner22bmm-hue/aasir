const fs = require("fs");
const path = require("path");

const configPath = path.join(__dirname, "..", "assets", "supabase-config.js");
const configSource = fs.readFileSync(configPath, "utf8");

const failures = [];

// ponytail: match the real placeholder tokens (SUPABASE_URL_PLACEHOLDER etc.),
// not the bare "PLACEHOLDER" substring used by the runtime guards in supabase-config.js.
if (/_PLACEHOLDER/.test(configSource)) {
  failures.push("assets/supabase-config.js ainda contem PLACEHOLDER.");
}

if (/service[_-]?role/i.test(configSource)) {
  failures.push("assets/supabase-config.js nao deve conter service_role.");
}

if (failures.length > 0) {
  console.error("Configuracao publica do Supabase invalida:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log("Configuracao publica do Supabase validada.");
