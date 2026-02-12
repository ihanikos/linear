#!/usr/bin/env node
import { LinearClient } from "@linear/sdk";
import chalk from "chalk";
import { Presets, SingleBar } from "cli-progress";
import dotenv from "dotenv";
import ora from "ora";

// Load environment variables
dotenv.config();

type LabelId = string;
type TeamId = string;

interface BulkResult {
  operation: string;
  issuesAffected: number;
  errors: { issueId: string; issueIdentifier?: string; error: string }[];
  dryRun: boolean;
}

interface Args {
  operation: string;
  teamId?: string;
  teamKey?: string;
  start?: string;
  end?: string;
  all?: boolean;
  labels?: string;
  fromLabel?: string;
  toLabel?: string;
  teams?: string;
  dryRun?: boolean;
}

/**
 * Parse command-line arguments
 */
function parseArgs(): Args {
  const args: Args = {
    operation: "",
  };

  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];

    switch (arg) {
      case "--add-labels":
        args.operation = "add-labels";
        break;
      case "--rename-labels":
        args.operation = "rename-labels";
        break;
      case "--team-id":
        args.teamId = process.argv[++i];
        break;
      case "--team-key":
        args.teamKey = process.argv[++i];
        break;
      case "--start":
        args.start = process.argv[++i];
        break;
      case "--end":
        args.end = process.argv[++i];
        break;
      case "--all":
        args.all = true;
        break;
      case "--labels":
        args.labels = process.argv[++i];
        break;
      case "--from-label":
        args.fromLabel = process.argv[++i];
        break;
      case "--to-label":
        args.toLabel = process.argv[++i];
        break;
      case "--teams":
        args.teams = process.argv[++i];
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--help":
        printHelp();
        process.exit(0);
        // eslint-disable-next-line no-fallthrough
        break;
      default:
        // Ignore unknown args
        break;
    }
  }

  return args;
}

/**
 * Print help message
 */
function printHelp(): void {
  console.log(chalk.bold("Linear Bulk Operations Tool\n"));

  console.log(chalk.bold("USAGE:"));
  console.log("  node dist/cli.cjs --add-labels [options]");
  console.log("  node dist/cli.cjs --rename-labels [options]\n");

  console.log(chalk.bold("OPTIONS:"));
  console.log(chalk.bold("  --add-labels"));
  console.log("    Add labels to issues");
  console.log(chalk.bold("  --rename-labels"));
  console.log("    Rename/migrate labels");
  console.log(chalk.bold("  --dry-run"));
  console.log("    Show what would happen without making changes");
  console.log("");

  console.log(chalk.bold("ADD LABELS OPTIONS:"));
  console.log(chalk.bold("  --team-id <id>"));
  console.log("    Team ID (use --team-key to specify by key instead)");
  console.log(chalk.bold("  --team-key <key>"));
  console.log("    Team key (e.g., ENG)");
  console.log(chalk.bold("  --start <number>"));
  console.log("    Start issue number (e.g., 1 for ENG-1)");
  console.log(chalk.bold("  --end <number>"));
  console.log("    End issue number (e.g., 100 for ENG-100)");
  console.log(chalk.bold("  --all"));
  console.log("    Process all issues in team");
  console.log(chalk.bold("  --labels <label1,label2,...>"));
  console.log("    Comma-separated list of label names to add");
  console.log("");

  console.log(chalk.bold("RENAME LABELS OPTIONS:"));
  console.log(chalk.bold("  --from-label <label>"));
  console.log("    Source label name (to find/remove)");
  console.log(chalk.bold("  --to-label <label>"));
  console.log("    Target label name (to add)");
  console.log(chalk.bold("  --teams <team1,team2,...>"));
  console.log("    Comma-separated list of team keys (e.g., ENG,PROD)");
  console.log(chalk.bold("  --start <number>"));
  console.log("    Start issue number (e.g., 1 for IHA-1)");
  console.log(chalk.bold("  --end <number>"));
  console.log("    End issue number (e.g., 100 for IHA-100)");
  console.log("");

  console.log(chalk.bold("EXAMPLES:"));
  console.log(chalk.gray("# Add labels to issues 1-100 in Engineering team"));
  console.log("  node dist/cli.cjs --add-labels --team-key ENG --start 1 --end 100 --labels Bug,Review");
  console.log("");
  console.log(chalk.gray("# Add labels to all issues in Engineering team (dry run)"));
  console.log("  node dist/cli.cjs --add-labels --team-key ENG --all --labels Backlog --dry-run");
  console.log("");
  console.log(chalk.gray("# Rename labels across teams"));
  console.log("  node dist/cli.cjs --rename-labels --from-label priority::1 --to-label High --teams ENG,PROD");
  console.log("");
  console.log(chalk.gray("# Rename labels across teams (dry run)"));
  console.log("  node dist/cli.cjs --rename-labels --from-label priority::1 --to-label High --teams ENG --dry-run");
  console.log("");
  console.log(chalk.gray("# Rename labels for issues 45-100 in IHA team"));
  console.log("  node dist/cli.cjs --rename-labels --from-label 'assigned-to-agent-smith' --to-label agent-smith --teams IHA --start 45 --end 100");
  console.log("");

  console.log(chalk.bold("ENVIRONMENT:"));
  console.log("  LINEAR_TOKEN - Linear API token (required)");
}

/**
 * Get Linear client with API token from environment
 */
function getClient(): LinearClient {
  const apiKey = process.env.LINEAR_TOKEN;
  if (!apiKey) {
    console.error(chalk.red("Error: LINEAR_TOKEN environment variable not set"));
    console.error(chalk.gray("Please set LINEAR_TOKEN environment variable"));
    console.error(chalk.gray("Generate a token at: https://linear.app/settings/account/security"));
    process.exit(1);
  }
  return new LinearClient({ apiKey });
}

/**
 * Find team by key
 */
function findTeamByKey(teams: any[], key: string): any {
  return teams.find((t) => t.key.toLowerCase() === key.toLowerCase());
}

/**
 * Find label by name
 */
function findLabelByName(labels: any[], name: string): any {
  return labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
}

/**
 * Main CLI function
 */
async function main(): Promise<void> {
  const args = parseArgs();
  const client = getClient();

  if (!args.operation) {
    console.error(chalk.red("Error: No operation specified"));
    console.error(chalk.gray("Use --help for usage information"));
    process.exit(1);
  }

  // Show dry-run mode
  if (args.dryRun) {
    console.log(chalk.yellow("DRY RUN MODE - No changes will be made\n"));
  }

  let result: BulkResult;

  if (args.operation === "add-labels") {
    result = await addLabelsToIssues(client, args);
  } else if (args.operation === "rename-labels") {
    result = await renameLabels(client, args);
  } else {
    console.error(chalk.red(`Error: Unknown operation: ${args.operation}`));
    process.exit(1);
  }

  printSummary(result);
}

/**
 * Add labels to a range of issues
 */
async function addLabelsToIssues(client: LinearClient, args: Args): Promise<BulkResult> {
  // Validate required args
  if (!args.teamId && !args.teamKey) {
    console.error(chalk.red("Error: --team-id or --team-key is required"));
    process.exit(1);
  }
  if (!args.all && (!args.start || !args.end)) {
    console.error(
      chalk.red(
        "Error: --start and --end are required (or use --all for all issues)"
      )
    );
    process.exit(1);
  }
  if (!args.labels) {
    console.error(chalk.red("Error: --labels is required"));
    console.error(chalk.gray("Example: --labels Bug,Review"));
    process.exit(1);
  }

  // Fetch teams
  const spinner = ora("Fetching teams and labels").start();
  const teams = await client.paginate(client.teams, {});
  const organization = await client.organization;

  // Find team
  const team = args.teamKey
    ? findTeamByKey(teams, args.teamKey)
    : teams.find((t) => t.id === args.teamId);

  if (!team) {
    spinner.stop();
    console.error(
      chalk.red(
        `Error: Team ${args.teamKey || args.teamId} not found`
      )
    );
    process.exit(1);
  }

  // Get all labels
  const teamLabels = await team.paginate(team.labels, {});
  const workspaceLabels = await client.paginate(organization.labels, {});
  const allLabels = [...teamLabels, ...workspaceLabels];

  // Parse label names
  const labelNames = args.labels.split(",").map((l) => l.trim());

  // Find label IDs
  const labelIds: string[] = [];
  const missingLabels: string[] = [];

  for (const labelName of labelNames) {
    const label = findLabelByName(allLabels, labelName);
    if (label) {
      labelIds.push(label.id);
    } else {
      missingLabels.push(labelName);
    }
  }

  // Handle missing labels
  if (missingLabels.length > 0) {
    spinner.stop();
    console.error(chalk.red(`Error: Labels not found: ${missingLabels.join(", ")}`));
    console.error(chalk.gray("\nAvailable labels:"));
    allLabels.slice(0, 20).forEach((l) => console.log(chalk.gray(`  - ${l.name}`)));
    if (allLabels.length > 20) {
      console.log(chalk.gray(`  ... and ${allLabels.length - 20} more`));
    }
    console.error(chalk.gray("\nPlease create missing labels in Linear first, then try again."));
    process.exit(1);
  } else {
    spinner.stop();
  }

  // Get issues
  const allIssues = await team.paginate(team.issues, {});
  let issues: any[] = [];

  if (args.all) {
    issues = allIssues;
    console.log(
      chalk.blue(`\nProcessing all ${issues.length} issues in team ${team.key}\n`)
    );
  } else {
    const startNumber = parseInt(args.start!);
    const endNumber = parseInt(args.end!);

    issues = allIssues.filter((issue) => {
      return issue.number >= startNumber && issue.number <= endNumber;
    });

    console.log(
      chalk.blue(
        `\nProcessing ${issues.length} issues in team ${team.key} (${team.key}-${startNumber} to ${team.key}-${endNumber})\n`
      )
    );
  }

  spinner.stop();

  if (issues.length === 0) {
    console.log(chalk.yellow("No issues found matching criteria"));
    return { operation: "add-labels", issuesAffected: 0, errors: [], dryRun: args.dryRun || false };
  }

  // Process issues
  return await processIssues(client, issues, async (issue) => {
    const updateResponse = await client.updateIssue(issue.id, {
      labelIds: [...new Set([...issue.labelIds, ...labelIds])],
    });
    return updateResponse.success;
  }, args.dryRun || false);
}

/**
 * Rename/migrate labels - find all issues with label A and change to label B
 */
async function renameLabels(client: LinearClient, args: Args): Promise<BulkResult> {
  // Validate required args
  if (!args.fromLabel) {
    console.error(chalk.red("Error: --from-label is required"));
    process.exit(1);
  }
  if (!args.toLabel) {
    console.error(chalk.red("Error: --to-label is required"));
    process.exit(1);
  }
  if (!args.teams) {
    console.error(chalk.red("Error: --teams is required"));
    console.error(chalk.gray("Example: --teams ENG,PROD"));
    process.exit(1);
  }

  // Fetch teams and labels
  const spinner = ora("Fetching teams and labels").start();
  const teams = await client.paginate(client.teams, {});
  const organization = await client.organization;

  // Get all labels from all teams and workspace
  const allLabels: any[] = [];
  for (const team of teams) {
    const teamLabels = await team.paginate(team.labels, {});
    allLabels.push(...teamLabels);
  }
  const workspaceLabels = await client.paginate(organization.labels, {});
  allLabels.push(...workspaceLabels);
  spinner.stop();

  // Find labels
  const sourceLabel = findLabelByName(allLabels, args.fromLabel);
  const targetLabel = findLabelByName(allLabels, args.toLabel);

  if (!sourceLabel) {
    console.error(chalk.red(`Error: Source label "${args.fromLabel}" not found`));
    console.error(chalk.gray("Available labels:"));
    allLabels.slice(0, 20).forEach((l) => console.log(chalk.gray(`  - ${l.name}`)));
    if (allLabels.length > 20) {
      console.log(chalk.gray(`  ... and ${allLabels.length - 20} more`));
    }
    process.exit(1);
  }

  if (!targetLabel) {
    console.error(chalk.red(`Error: Target label "${args.toLabel}" not found`));
    console.error(chalk.gray("Available labels:"));
    allLabels.slice(0, 20).forEach((l) => console.log(chalk.gray(`  - ${l.name}`)));
    if (allLabels.length > 20) {
      console.log(chalk.gray(`  ... and ${allLabels.length - 20} more`));
    }
    process.exit(1);
  }

  // Parse team keys
  const teamKeys = args.teams.split(",").map((t) => t.trim());
  const targetTeams = teamKeys
    .map((key) => findTeamByKey(teams, key))
    .filter((t) => t !== undefined);

  if (targetTeams.length === 0) {
    console.error(chalk.red(`Error: No valid teams found: ${teamKeys.join(", ")}`));
    process.exit(1);
  }

  console.log(
    chalk.blue(
      `\nFinding issues with label "${args.fromLabel}" in teams: ${targetTeams.map((t) => t.key).join(", ")}\n`
    )
  );

  // Find all issues with source label
  spinner.text = "Fetching and filtering issues";
  spinner.start();

  const allIssues: any[] = [];
  for (const team of targetTeams) {
    const teamIssues = await team.paginate(team.issues, {});
    allIssues.push(...teamIssues);
  }

  // Filter issues that have source label
  const issuesWithSourceLabel: any[] = [];
  for (const issue of allIssues) {
    const labelsConnection = await issue.labels();
    if (!labelsConnection) continue;

    const hasSourceLabel = labelsConnection.nodes.some(
      (node: { id: string }) => node.id === sourceLabel.id
    );

    if (hasSourceLabel) {
      issuesWithSourceLabel.push(issue);
    }
  }

  spinner.stop();

  console.log(
    chalk.blue(`Found ${issuesWithSourceLabel.length} issue(s) with label "${args.fromLabel}"\n`)
  );

  // Apply range filtering if specified
  let issuesToProcess = issuesWithSourceLabel;
  if (args.start || args.end) {
    const startNumber = args.start ? parseInt(args.start) : 0;
    const endNumber = args.end ? parseInt(args.end) : Infinity;

    issuesToProcess = issuesWithSourceLabel.filter(
      (issue) => issue.number >= startNumber && issue.number <= endNumber
    );

    console.log(
      chalk.blue(
        `Filtered to ${issuesToProcess.length} issue(s) in range ${
          args.start || "0"
        }-${args.end || "∞"}\n`
      )
    );
  }

  if (issuesToProcess.length === 0) {
    return {
      operation: "rename-labels",
      issuesAffected: 0,
      errors: [],
      dryRun: args.dryRun || false,
    };
  }

  // Show example issue
  console.log(chalk.gray(`Example issue: ${issuesToProcess[0].identifier}`));

  console.log(
    chalk.gray(
      `Operation: Rename "${args.fromLabel}" → "${args.toLabel}" and remove "${args.fromLabel}"\n`
    )
  );

  // Process issues
  return await processIssues(client, issuesToProcess, async (issue) => {
    let newLabelIds = [...issue.labelIds];

    // Add target label if not already present
    if (!newLabelIds.includes(targetLabel.id)) {
      newLabelIds.push(targetLabel.id);
    }

    // Remove source label
    newLabelIds = newLabelIds.filter((id) => id !== sourceLabel.id);

    const updateResponse = await client.updateIssue(issue.id, {
      labelIds: newLabelIds,
    });
    return updateResponse.success;
  }, args.dryRun || false);
}

/**
 * Generic function to process issues with progress tracking
 */
async function processIssues(
  client: LinearClient,
  issues: any[],
  processor: (issue: any) => Promise<boolean>,
  dryRun: boolean = false
): Promise<BulkResult> {
  const result: BulkResult = {
    operation: "",
    issuesAffected: 0,
    errors: [],
    dryRun: dryRun,
  };

  const progressBar = new SingleBar({}, Presets.shades_classic);
  progressBar.start(issues.length, 0);

  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i];

    try {
      if (dryRun) {
        // In dry-run mode, simulate success
        result.issuesAffected++;
      } else {
        const success = await processor(issue);
        if (success) {
          result.issuesAffected++;
        }
      }
    } catch (error) {
      if (!dryRun) {
        result.errors.push({
          issueId: issue.id,
          issueIdentifier: issue.identifier,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    progressBar.increment();

    // Update progress text every 10 issues
    if (i % 10 === 0) {
      progressBar.update(i);
    }
  }

  progressBar.stop();

  return result;
}

/**
 * Print operation summary
 */
function printSummary(result: BulkResult): void {
  console.log(chalk.bold("\n=== Operation Summary ===\n"));

  console.log(chalk.bold(`Operation:`), ` ${result.operation}`);
  if (result.dryRun) {
    console.log(chalk.bold(`Mode:`), ` ${chalk.yellow("DRY RUN (no changes made)")}`);
  }
  console.log(chalk.bold(`Issues affected:`), ` ${chalk.green(result.issuesAffected)}`);

  if (result.errors.length > 0 && !result.dryRun) {
    console.log(chalk.bold(`Errors:`), ` ${chalk.red(result.errors.length)}`);
    console.log("");
    result.errors.slice(0, 5).forEach((error) => {
      console.log(
        chalk.red(
          `  - ${error.issueIdentifier || error.issueId}: ${error.error}`
        )
      );
    });
    if (result.errors.length > 5) {
      console.log(chalk.red(`  ... and ${result.errors.length - 5} more`));
    }
  }

  console.log("");
}

// Run CLI
main().catch((error) => {
  console.error(chalk.red("Error:"));
  console.error(error);
  process.exit(1);
});
