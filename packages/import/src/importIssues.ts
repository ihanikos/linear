/* eslint-disable no-console */
import { LinearClient } from "@linear/sdk";
import chalk from "chalk";
import { Presets, SingleBar } from "cli-progress";
import { format } from "date-fns";
import inquirer from "inquirer";
import uniq from "lodash/uniq.js";
import ora from "ora";
import { handleLabels } from "./helpers/labelManager.ts";
import type { Comment, Importer, ImportResult } from "./types.ts";
import { replaceImagesInMarkdown } from "./utils/replaceImages.ts";

type Id = string;

interface ImportAnswers {
  newTeam: boolean;
  includeComments?: boolean;
  includeProject?: string;
  selfAssign?: boolean;
  targetAssignee?: string;
  targetProjectId?: boolean;
  targetTeamId?: string;
  teamName?: string;
  dryRun?: boolean;
}

enum IssueStatus {
  Backlog = "backlog",
  Started = "started",
  Completed = "completed",
}

const MAX_DESCRIPTION_LENGTH = 250000;

const defaultStateColors: Record<IssueStatus, string> = {
  [IssueStatus.Backlog]: "#bec2c8",
  [IssueStatus.Started]: "#f2c94c",
  [IssueStatus.Completed]: "#5e6ad2",
};

/**
 * Extracts the backlink URL from an issue description.
 * Pattern: [View original issue in SERVICE](URL) or [View original issue in SERVICE](<URL>)
 * Linear wraps URLs in angle brackets, so we need to handle both formats.
 */
const extractBacklinkUrl = (description: string | undefined): string | undefined => {
  if (!description) {
    return undefined;
  }

  const backlinkMatch = description.match(/\[View original issue in [^\]]+\]\(<?([^>)]+)>?\)/);
  return backlinkMatch ? backlinkMatch[1] : undefined;
};

/**
 * Fetches existing issues in a team and builds a map of backlink URLs to issue IDs.
 */
const buildExistingIssueUrlMap = async (
  client: LinearClient,
  teamId: string
): Promise<Record<string, { id: string; title: string; url: string }>> => {
  const team = await client.team(teamId);
  if (!team) {
    return {};
  }

  const existingIssues = await team.paginate(team.issues, {});
  const urlMap: Record<string, { id: string; title: string; url: string }> = {};

  for (const issue of existingIssues) {
    const backlinkUrl = extractBacklinkUrl(issue.description);
    if (backlinkUrl) {
      urlMap[backlinkUrl] = {
        id: issue.id,
        title: issue.title,
        url: `https://linear.app/issue/${issue.id}`,
      };
    }
  }

  return urlMap;
};

/**
 * Import issues into Linear via the API.
 */
export const importIssues = async (
  apiKey: string,
  importer: Importer,
  apiUrl?: string,
  dryRun = false
): Promise<void> => {
  const client = new LinearClient({ apiKey, apiUrl });
  const importData = await importer.import();

  const viewerQuery = await client.viewer;

  let spinner = ora("Fetching teams and users").start();

  const allTeams = await client.paginate(client.teams, {});
  allTeams.sort((a, b) => a.displayName.localeCompare(b.displayName));

  const allUsers = await client.paginate(client.users, { includeDisabled: false });

  spinner.stop();
  const viewer = viewerQuery?.id;

  // Prompt the user to either get or create a team
  const importAnswers = await inquirer.prompt<ImportAnswers>([
    {
      type: "confirm",
      name: "newTeam",
      message: "Do you want to create a new team for imported issues?",
      default: true,
    },
    {
      type: "input",
      name: "teamName",
      message: "Name of the team:",
      default: importer.defaultTeamName || importer.name,
      when: (answers: ImportAnswers) => {
        return answers.newTeam;
      },
    },
    {
      type: "list",
      name: "targetTeamId",
      message: "Import into team:",
      choices: async () => {
        return allTeams.map(team => ({
          name: `[${team.key}] ${team.displayName}`,
          value: team.id,
        }));
      },
      when: (answers: ImportAnswers) => {
        return !answers.newTeam;
      },
    },
    {
      type: "confirm",
      name: "includeProject",
      message: "Do you want to import to a specific project?",
      when: async (answers: ImportAnswers) => {
        // if no team is selected then don't show projects screen
        if (!answers.targetTeamId) {
          return false;
        }

        const team = await client.team(answers.targetTeamId);
        const teamProjects = await team?.projects();

        const projects = teamProjects?.nodes ?? [];
        return projects.length > 0;
      },
    },
    {
      type: "list",
      name: "targetProjectId",
      message: "Import into project:",
      choices: async (answers: ImportAnswers) => {
        // if no team is selected then don't show projects screen
        if (!answers.targetTeamId) {
          return false;
        }

        const team = await client.team(answers.targetTeamId);
        const teamProjects = await team?.projects();

        const projects = teamProjects?.nodes ?? [];
        return projects.map(project => ({
          name: project.name,
          value: project.id,
        }));
      },
      when: (answers: ImportAnswers) => {
        return answers.includeProject;
      },
    },
    {
      type: "confirm",
      name: "includeComments",
      message: "Do you want to include comments in the issue description?",
      when: () => {
        return !!importData.issues.find(issue => issue.comments && issue.comments.length > 0);
      },
    },
    {
      type: "confirm",
      name: "selfAssign",
      message: "Do you want to assign these issues to yourself?",
      default: true,
    },
    {
      type: "list",
      name: "targetAssignee",
      message: "Assign to user:",
      choices: () => {
        const map = allUsers.map(user => ({
          name: user.name,
          value: user.id,
        }));

        map.unshift({ name: "[Unassigned]", value: "" });
        map.unshift({ name: "[Provided assignee]", value: "{{assignee}}" });

        return map;
      },
      when: (answers: ImportAnswers) => {
        return !answers.selfAssign;
      },
    },
  ]);

  let teamKey: string | undefined;
  let teamId: Id | undefined;
  if (importAnswers.newTeam) {
    // Create a new team
    const teamResponse = await client.createTeam({
      name: importAnswers.teamName as string,
    });
    const team = await teamResponse?.team;

    teamKey = team?.key;
    teamId = team?.id;
  } else {
    // Use existing team
    const existingTeam = allTeams?.find(team => team.id === importAnswers.targetTeamId);

    teamKey = existingTeam?.key;
    teamId = importAnswers.targetTeamId as string;
  }

  if (!teamId) {
    throw new Error("No team id found");
  }

  const teamInfo = await client.team(teamId);
  const organization = await client.organization;

  spinner = ora("Fetching labels").start();

  const allTeamLabels = await teamInfo.paginate(teamInfo.labels, {});
  const allWorkspaceLabels = await client.paginate(organization.labels, {});

  spinner.stop();
  spinner = ora("Fetching workflow states").start();

  const workflowStates = await teamInfo?.states();

  spinner.stop();
  spinner = ora("Updating labels").start();

  const projectId = importAnswers.targetProjectId;
  const labelMapping = await handleLabels(client, importData, teamId, [...allTeamLabels, ...allWorkspaceLabels]);

  const existingStateMap = {} as { [name: string]: string };
  for (const state of workflowStates?.nodes ?? []) {
    const stateName = state.name?.toLowerCase();
    if (stateName && state.id && !existingStateMap[stateName]) {
      existingStateMap[stateName] = state.id;
    }
  }

  const existingUserMapByName = {} as { [name: string]: string };
  const existingUserMapByEmail = {} as { [email: string]: string };
  for (const user of allUsers) {
    const userName = user.name?.toLowerCase();
    if (userName && !existingUserMapByName[userName]) {
      existingUserMapByName[userName] = user.id;
    }

    if (!existingUserMapByEmail[user.email]) {
      existingUserMapByEmail[user.email] = user.id;
    }
  }

  spinner.stop();
  const issuesProgressBar = new SingleBar({}, Presets.shades_classic);
  issuesProgressBar.start(importData.issues.length, 0);
  let issueCursor = 0;

  // Fetch existing issues for duplicate detection
  spinner = ora("Fetching existing issues for duplicate detection").start();
  const existingIssueUrlMap = await buildExistingIssueUrlMap(client, teamId);
  spinner.stop();

  const skippedIssues: {
    externalUrl: string;
    linearIssueId: string;
    linearIssueTitle: string;
    linearUrl: string;
  }[] = [];

  const wouldCreateIssues: {
    title: string;
    externalUrl: string | undefined;
  }[] = [];

  // Create issues
  for (const issue of importData.issues) {
    const issueDescription = issue.description
      ? await replaceImagesInMarkdown(client, issue.description, importData.resourceURLSuffix)
      : undefined;

    let description =
      importAnswers.includeComments && issue.comments
        ? await buildComments(client, issueDescription || "", issue.comments, importData)
        : issueDescription;

    // Truncate description if it exceeds Linear's limit
    if (description && description.length > MAX_DESCRIPTION_LENGTH) {
      description = truncateDescription(description);
    }

    const labelIds = issue.labels ? uniq(issue.labels.map(labelId => labelMapping[labelId].id)) : undefined;

    let stateId = !!issue.status ? existingStateMap[issue.status.toLowerCase()] : undefined;
    // Create a new state since one doesn't already exist with this name
    if (!stateId && issue.status) {
      let stateType = IssueStatus.Backlog;
      if (issue.completedAt) {
        stateType = IssueStatus.Completed;
      } else if (issue.startedAt) {
        stateType = IssueStatus.Started;
      }
      const newStateResult = await client.createWorkflowState({
        name: issue.status,
        teamId,
        color: defaultStateColors[stateType],
        type: stateType,
      });
      if (newStateResult?.success) {
        const newState = await newStateResult.workflowState;
        if (newState?.id) {
          existingStateMap[issue.status.toLowerCase()] = newState.id;
          stateId = newState.id;
        }
      }
    }

    const issueAssigneeId = issue.assigneeId?.toLowerCase();
    const existingAssigneeId: Id | undefined = !!issueAssigneeId
      ? (existingUserMapByEmail[issueAssigneeId] ?? existingUserMapByName[issueAssigneeId])
      : undefined;

    let assigneeId: Id | undefined;
    if (importAnswers.selfAssign) {
      assigneeId = viewer;
    } else if (importAnswers.targetAssignee === "{{assignee}}") {
      assigneeId = existingAssigneeId;
    } else {
      assigneeId = importAnswers.targetAssignee || undefined;
    }

    const formattedDueDate = issue.dueDate ? format(issue.dueDate, "yyyy-MM-dd") : undefined;

    // Check for duplicate based on backlink URL
    const issueBacklinkUrl = extractBacklinkUrl(description);
    const existingDuplicate = issueBacklinkUrl ? existingIssueUrlMap[issueBacklinkUrl] : undefined;

    if (existingDuplicate) {
      // Issue already exists, skip it
      skippedIssues.push({
        externalUrl: issueBacklinkUrl,
        linearIssueId: existingDuplicate.id,
        linearIssueTitle: existingDuplicate.title,
        linearUrl: existingDuplicate.url,
      });
      issueCursor++;
      issuesProgressBar.update(issueCursor);
      continue;
    }

    if (dryRun) {
      // In dry-run mode, just track what would be created
      wouldCreateIssues.push({
        title: issue.title,
        externalUrl: issueBacklinkUrl,
      });
      issueCursor++;
      issuesProgressBar.update(issueCursor);
      continue;
    }

    try {
      const createdIssue = await createIssueWithRetries(client, {
        teamId,
        projectId: projectId as unknown as string,
        title: issue.title,
        description,
        priority: issue.priority,
        labelIds,
        stateId,
        assigneeId,
        createdAt: issue.createdAt,
        completedAt: issue.completedAt,
        dueDate: formattedDueDate,
        estimate: issue.estimate,
      });

      if (issue.archived) {
        await (await createdIssue.issue)?.archive();
      }

      issueCursor++;
      issuesProgressBar.update(issueCursor);
    } catch (error) {
      issuesProgressBar.stop();
      throw error;
    }
  }

  issuesProgressBar.stop();

  if (dryRun) {
    console.info(chalk.blue.bold("DRY RUN - No issues were actually created.\n"));

    if (skippedIssues.length > 0) {
      console.info(chalk.yellow.bold(`\n${skippedIssues.length} issue(s) would be skipped (already exist in Linear):`));
      console.info(chalk.gray("-".repeat(80)));

      for (const skipped of skippedIssues) {
        console.info(chalk.white(`External URL: ${skipped.externalUrl}`));
        console.info(chalk.dim(`  → Linear issue: ${skipped.linearIssueTitle}`));
        console.info(chalk.dim(`  → Linear URL: ${skipped.linearUrl}`));
        console.info(chalk.dim(`  → Issue ID: ${skipped.linearIssueId}\n`));
      }
    }

    if (wouldCreateIssues.length > 0) {
      console.info(chalk.green.bold(`\n${wouldCreateIssues.length} new issue(s) would be created:\n`));
      console.info(chalk.gray("-".repeat(80)));

      for (const issue of wouldCreateIssues) {
        console.info(chalk.white(`Title: ${issue.title}`));
        if (issue.externalUrl) {
          console.info(chalk.dim(`  → External URL: ${issue.externalUrl}\n`));
        } else {
          console.info(chalk.dim(`  → No external URL\n`));
        }
      }
    }

    console.info(chalk.green(`\nTotal: ${skippedIssues.length} skipped, ${wouldCreateIssues.length} created`));
    return;
  }

  if (skippedIssues.length > 0) {
    console.info(chalk.yellow(`${skippedIssues.length} issue(s) skipped (already exist in Linear)`));
  }

  console.info(chalk.green(`${importer.name} issues imported to your team: https://linear.app/team/${teamKey}/all`));
};

// Build comments into issue description
const buildComments = async (
  client: LinearClient,
  description: string,
  comments: Comment[],
  importData: ImportResult
) => {
  const newComments: string[] = [];
  for (const comment of comments) {
    const user = importData.users[comment.userId];
    const date = comment.createdAt ? comment.createdAt.toISOString().split("T")[0] : undefined;

    const body = await replaceImagesInMarkdown(client, comment.body || "", importData.resourceURLSuffix);
    newComments.push(`**${user.name}**${" " + date}\n\n${body}\n`);
  }
  return `${description}\n\n---\n\n${newComments.join("\n\n")}`;
};

const createIssueWithRetries = async (
  client: LinearClient,
  input: Parameters<LinearClient["createIssue"]>[0],
  retries = 3
): ReturnType<LinearClient["createIssue"]> => {
  try {
    return await client.createIssue(input);
  } catch (error) {
    if (error.type === "Ratelimited" && retries > 0) {
      // Hard-coded to 1 minute for now; when we do LIN-17685, we can use the X-RateLimit-Endpoint-Requests-Remaining
      // header to find out how long to wait.
      await new Promise(resolve => setTimeout(resolve, 60000));
      return createIssueWithRetries(client, input, retries - 1);
    } else {
      throw error;
    }
  }
};

/**
 * Truncates the issue description to fit within Linear's 250,000 character limit.
 * Preserves the original description and truncates comments from the end if needed.
 * Always preserves the backlink URL at the end.
 */
const truncateDescription = (description: string): string => {
  if (description.length <= MAX_DESCRIPTION_LENGTH) {
    return description;
  }

  // Extract and preserve the backlink URL
  const backlinkMatch = description.match(/(\n\n\[View original issue in [^\]]+\]\(<?[^>)]+>?\))/);
  const backlink = backlinkMatch ? backlinkMatch[0] : "";
  const contentWithoutBacklink = backlinkMatch ? description.slice(0, -backlink.length) : description;

  if (contentWithoutBacklink.length <= MAX_DESCRIPTION_LENGTH) {
    return description;
  }

  // Find the separator between description and comments
  const separatorIndex = contentWithoutBacklink.indexOf("\n\n---\n\n");

  if (separatorIndex === -1) {
    // No comments section, just truncate the description
    const descriptionNotice = "\n\n[⚠️ Description truncated due to length limit]";
    const descriptionAllowedLength = MAX_DESCRIPTION_LENGTH - backlink.length - descriptionNotice.length;
    return contentWithoutBacklink.slice(0, descriptionAllowedLength) + descriptionNotice + backlink;
  }

  // Preserve the original description
  const originalDescription = contentWithoutBacklink.slice(0, separatorIndex);
  const commentsSection = contentWithoutBacklink.slice(separatorIndex);

  if (originalDescription.length >= MAX_DESCRIPTION_LENGTH - backlink.length) {
    // Original description is already too long
    const descriptionNotice = "\n\n[⚠️ Description truncated due to length limit]";
    const descriptionAllowedLength = MAX_DESCRIPTION_LENGTH - backlink.length - descriptionNotice.length;
    return originalDescription.slice(0, descriptionAllowedLength) + descriptionNotice + backlink;
  }

  // Calculate space available for comments
  const truncationNotice = "\n\n[⚠️ Comments truncated due to length limit]";
  const allowedLength = MAX_DESCRIPTION_LENGTH - originalDescription.length - backlink.length - truncationNotice.length;

  if (allowedLength <= 0) {
    return originalDescription + truncationNotice + backlink;
  }

  // Truncate comments from the end
  return originalDescription + commentsSection.slice(0, allowedLength) + truncationNotice + backlink;
};
