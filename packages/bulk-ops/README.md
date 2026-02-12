# Linear Bulk Operations Tool

Non-interactive CLI tool to perform bulk operations on Linear issues and labels.

## Features

1. **Add labels to issues** - Bulk add labels to a range of issues
2. **Rename/migrate labels** - Find all issues with label A and replace with label B
3. **Dry-run mode** - Preview changes without making them

## Installation

```bash
cd packages/bulk-ops
npm install
npm run build
```

## Authentication

Set your Linear API token as an environment variable:

```bash
export LINEAR_TOKEN=your_api_token_here
```

Or create a `.env` file in your working directory:

```
LINEAR_TOKEN=your_api_token_here
```

Generate an API token at: https://linear.app/settings/account/security

## Usage

```bash
cd packages/bulk-ops
node dist/cli.cjs [operation] [options] [--dry-run]
```

**Use `--dry-run` to preview changes without making them.**

## Operations

### Add Labels to Issues

Add one or more labels to issues in a team.

```bash
node dist/cli.cjs --add-labels --team-key ENG --start 1 --end 100 --labels Bug,Review
```

**Options:**
- `--team-id <id>` - Team ID
- `--team-key <key>` - Team key (e.g., ENG)
- `--start <number>` - Start issue number (e.g., 1 for ENG-1)
- `--end <number>` - End issue number (e.g., 100 for ENG-100)
- `--all` - Process all issues in team (instead of range)
- `--labels <label1,label2,...>` - Comma-separated list of label names to add
- `--dry-run` - Show what would happen without making changes

**Examples:**

Add labels to issues 1-100 in Engineering team:
```bash
node dist/cli.cjs --add-labels --team-key ENG --start 1 --end 100 --labels Bug,Review
```

Preview changes (dry run):
```bash
node dist/cli.cjs --add-labels --team-key ENG --start 1 --end 100 --labels Bug,Review --dry-run
```

Add labels to all issues in Engineering team:
```bash
node dist/cli.cjs --add-labels --team-key ENG --all --labels Backlog
```

### Rename/Migrate Labels

Find all issues with label A and replace with label B.

```bash
node dist/cli.cjs --rename-labels --from-label "priority::1" --to-label High --teams ENG,PROD
```

**Options:**
- `--from-label <label>` - Source label name (to find/remove)
- `--to-label <label>` - Target label name (to add)
- `--teams <team1,team2,...>` - Comma-separated list of team keys (e.g., ENG,PROD)
- `--start <number>` - Start issue number (e.g., 1 for IHA-1)
- `--end <number>` - End issue number (e.g., 100 for IHA-100)
- `--remove-source` - Remove source label from issues after adding target label (default: true)
- `--dry-run` - Show what would happen without making changes

**Examples:**

Rename label across multiple teams:
```bash
node dist/cli.cjs --rename-labels --from-label "priority::1" --to-label High --teams ENG,PROD
```

Preview changes (dry run):
```bash
node dist/cli.cjs --rename-labels --from-label "priority::1" --to-label High --teams ENG --dry-run
```

Rename label for issues in a range:
```bash
node dist/cli.cjs --rename-labels --from-label "assigned-to-agent-smith" --to-label agent-smith --teams IHA --start 45 --end 100
```

## Progress Indicators

The tool shows progress throughout:

- **Loading spinner** - While fetching teams/issues
- **Progress bar** - While processing issues
- **Per-issue updates** - Progress bar updates continuously
- **Summary** - Shows affected issues and errors

## Example Output

```
Processing 100 issues in team ENG (ENG-1 to ENG-100)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 100% | 100/100

=== Operation Summary ===

Operation: add-labels
Issues affected: 100
```

## Dry Run Example

```
DRY RUN MODE - No changes will be made

Processing 100 issues in team ENG (ENG-1 to ENG-100)

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 100% | 100/100

=== Operation Summary ===

Operation: add-labels
Mode: DRY RUN (no changes made)
Issues affected: 100
```

## Error Handling

If errors occur during processing:
- Tool continues processing remaining issues
- Errors are logged in summary
- Example: ` - ENG-123: Rate limit exceeded`

## Use Cases

### 1. Bulk Categorization
After importing issues, bulk add labels like:
- "Needs Review"
- "Backlog"
- "Q1 2025"

```bash
# Preview first
node dist/cli.cjs --add-labels --team-key ENG --all --labels "Needs Review,Backlog" --dry-run

# Then execute
node dist/cli.cjs --add-labels --team-key ENG --all --labels "Needs Review,Backlog"
```

### 2. Label Cleanup/Migration
Migrate from old label scheme:
- "priority::1" → "Urgent"
- "type::bug" → "Bug"

```bash
# Preview first
node dist/cli.cjs --rename-labels --from-label "priority::1" --to-label Urgent --teams ENG --dry-run

# Then execute
node dist/cli.cjs --rename-labels --from-label "priority::1" --to-label Urgent --teams ENG
```

Migrate labels for specific issue range:
```bash
node dist/cli.cjs --rename-labels --from-label "assigned-to-agent-smith" --to-label agent-smith --teams IHA --start 45 --end 100
```

### 3. Team-wide Updates
Add labels to all issues in a team:
- "Q1 Review"
- "Migration"
- "Legacy"

```bash
node dist/cli.cjs --add-labels --team-key ENG --all --labels "Q1 Review"
```

## Help

For complete usage information:
```bash
node dist/cli.cjs --help
```

