#!/usr/bin/env node

/**
 * Decides whether to regenerate embedded API documentation.
 *
 * This script:
 * 1. Checks if regeneration is needed
 * 2. If yes: runs the full regeneration pipeline
 * 3. If no: skips regeneration
 * 4. Always exits with code 0 (success)
 *
 * Usage:
 *   node prepare-embedded-api-docs.js [--force] [--ci]
 *
 * Environment variables:
 *   DEBUG=true    Enable debug logging
 */

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { SPEC_CACHE_PATH, API_SIDEBAR_PATH, API_DOCS_OUTPUT_DIR, EMBEDDED_API_SPEC_URL } = require("./constants");

// ============================================================================
// Configuration
// ============================================================================

const DEBUG = process.env.DEBUG === "true";

// ============================================================================
// CLI Arguments
// ============================================================================

const forceRegen = process.argv.includes("--force");
const ciEnvironment = process.argv.includes("--ci");

function log(message) {
  // if (DEBUG || ciEnvironment) {
    console.log(message);
  // }
}

function logError(message) {
  console.error(message);
}

// ============================================================================
// Detection Logic
// ============================================================================

/**
 * Fetch the remote spec and compare it with the cached version
 * Returns true if specs are different (regeneration needed)
 */
function specChangedRemotely() {
  return new Promise(async (resolve) => {
    try {
      const https = require("https");

      log("🔄 Fetching remote API spec...");

      https
        .get(EMBEDDED_API_SPEC_URL, (response) => {
          if (response.statusCode !== 200) {
            logError(
              `⚠️  Failed to fetch remote spec: ${response.statusCode}`
            );
            // If fetch fails, assume changes (conservative approach)
            log("   Defaulting to regenerate");
            resolve(true);
            return;
          }

          let data = "";

          response.on("data", (chunk) => {
            data += chunk;
          });

          response.on("end", () => {
            try {
              const remoteSpec = JSON.parse(data);

              // Load cached spec
              if (!fs.existsSync(SPEC_CACHE_PATH)) {
                log("✅ No cached spec found, regenerating...");
                resolve(true);
                return;
              }

              const cachedContent = fs.readFileSync(SPEC_CACHE_PATH, "utf8");
              const cachedSpec = JSON.parse(cachedContent);

              // Compare specs by converting to JSON strings
              const remoteJson = JSON.stringify(remoteSpec, null, 2);
              const cachedJson = JSON.stringify(cachedSpec, null, 2);

              if (remoteJson === cachedJson) {
                log("✅ Remote spec matches cached spec, no changes detected");
                resolve(false);
              } else {
                log("✅ Remote spec differs from cached spec, regenerating...");
                resolve(true);
              }
            } catch (e) {
              logError(`⚠️  Error comparing specs: ${e.message}`);
              // If comparison fails, regenerate (safer)
              log("   Defaulting to regenerate");
              resolve(true);
            }
          });
        })
        .on("error", (error) => {
          logError(`⚠️  Network error fetching remote spec: ${error.message}`);
          // If fetch fails, assume changes (conservative approach)
          log("   Defaulting to regenerate");
          resolve(true);
        });
    } catch (e) {
      logError(`⚠️  Unexpected error in spec comparison: ${e.message}`);
      resolve(true);
    }
  });
}

/**
 * Check if generated API documentation files exist and are valid
 * Missing files indicate generation hasn't run yet
 */
function generatedFilesMissing() {
  try {
    // sidebar.ts is the main indicator file - if it exists, generation likely succeeded
    const sidebarPath = API_SIDEBAR_PATH;
    const sidebarExists = fs.existsSync(sidebarPath);

    if (!sidebarExists) {
      log("✅ Generated files missing (sidebar.ts not found), regenerating...");
      return true;
    }

    // Optionally check if API output directory exists and has content
    const apiDocsDir = path.dirname(sidebarPath);
    const dirExists = fs.existsSync(apiDocsDir);

    if (!dirExists) {
      log("✅ API docs directory missing, regenerating...");
      return true;
    }

    // Check that directory is not empty (ignore .gitignore and README.txt)
    const files = fs
      .readdirSync(apiDocsDir)
      .filter((f) => f !== ".gitignore" && f !== "README.txt");
    if (files.length === 0) {
      log("✅ API docs directory is empty, regenerating...");
      return true;
    }

    log(`ℹ️  Generated files present (${files.length} files found)`);
    return false;
  } catch (e) {
    logError("⚠️  Error checking generated files, defaulting to regenerate");
    logError(`   Error: ${e.message}`);
    return true;
  }
}

/**
 * Check if the spec file exists and is valid JSON
 */
function specFileIsValid() {
  try {
    if (!fs.existsSync(SPEC_CACHE_PATH)) {
      log("⚠️  Spec cache file not found");
      return false;
    }

    const content = fs.readFileSync(SPEC_CACHE_PATH, "utf8");
    JSON.parse(content);
    log("✅ Spec file is valid JSON");
    return true;
  } catch (e) {
    logError(`⚠️  Spec file is invalid: ${e.message}`);
    return false;
  }
}

// ============================================================================
// Main Decision Logic
// ============================================================================

/**
 * Determine if regeneration is needed
 * This is async because it needs to fetch the remote spec
 */
async function shouldRegenerate() {
  log("🔍 Checking if API docs regeneration is needed...");

  // Force flag overrides everything
  if (forceRegen) {
    log("🔄 Force regeneration requested via --force flag");
    return true;
  }

  // Check for missing generated files (always regenerate if missing)
  if (generatedFilesMissing()) {
    return true;
  }

  // Validate spec file integrity
  if (!specFileIsValid()) {
    log("⚠️  Spec file invalid, regenerating as precaution");
    return true;
  }

  // Check if remote spec has changed compared to cached version
  const specChanged = await specChangedRemotely();
  if (specChanged) {
    return true;
  }

  // No changes detected
  log("⏭️  Skipping API docs generation (no changes detected)");
  return false;
}

// ============================================================================
// Execution
// ============================================================================

// Regenerate API docs
function regenerateApiDocs() {
  try {
    log("⚙️  Regenerating API docs...");
    execSync("pnpm run gen-embedded-api-docs", { stdio: "inherit" });

    log("📝 Processing API spec...");
    execSync("node src/scripts/embedded-api/prepare-embedded-api-spec.js && pnpm prettier --write src/data/embedded_api_spec.json", { stdio: "inherit" });

    log("✅ API docs regeneration completed successfully");
    return true;
  } catch (e) {
    logError("❌ Failed to regenerate API docs");
    logError(`   Error: ${e.message}`);
    return false;
  }
}

// Main execution
(async () => {
  const startTime = Date.now();
  console.log("[prepare-embedded-api] Starting script...");

  try {
    const willRegenerate = await shouldRegenerate();

    if (willRegenerate) {
      log("📝 API docs will be regenerated");
      log("");

      const success = regenerateApiDocs();

      if (!success) {
        logError("");
        logError("⚠️  API docs regeneration failed, but build will continue");
        // Still exit 0 so build doesn't fail
      }
      log("");
      const duration = Date.now() - startTime;
      console.log(`[prepare-embedded-api] ✅ Completed in ${duration}ms`);
      process.exit(0);
    } else {
      log("✅ API docs regeneration skipped - no changes detected");
      log("");
      const duration = Date.now() - startTime;
      console.log(`[prepare-embedded-api] ✅ Completed in ${duration}ms`);
      process.exit(0);
    }
  } catch (e) {
    logError("💥 Unexpected error in change detection logic");
    logError(`   Error: ${e.message}`);
    logError("   Defaulting to regeneration for safety");
    log("");

    const success = regenerateApiDocs();

    if (!success) {
      logError("");
      logError("⚠️  API docs regeneration failed, but build will continue");
    }
    log("");
    const duration = Date.now() - startTime;
    console.log(`[prepare-embedded-api] ⚠️  Completed in ${duration}ms (with errors)`);
    process.exit(0);
  }
})();
