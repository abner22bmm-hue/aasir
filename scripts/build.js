const fs = require("fs");
const path = require("path");

const templatePath = path.join(__dirname, "..", "assets", "supabase-config.template.js");
const configPath = path.join(__dirname, "..", "assets", "supabase-config.js");

if (!fs.existsSync(templatePath)) {
  console.error("Template file not found at " + templatePath);
  process.exit(1);
}

let templateContent = fs.readFileSync(templatePath, "utf8");

const supabaseUrl = process.env.SUPABASE_URL || "SUPABASE_URL_PLACEHOLDER";
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || "SUPABASE_ANON_KEY_PLACEHOLDER";

templateContent = templateContent
  .replace("SUPABASE_URL_PLACEHOLDER", supabaseUrl)
  .replace("SUPABASE_ANON_KEY_PLACEHOLDER", supabaseAnonKey);

fs.writeFileSync(configPath, templateContent, "utf8");
console.log("Configuration file assets/supabase-config.js generated successfully.");
