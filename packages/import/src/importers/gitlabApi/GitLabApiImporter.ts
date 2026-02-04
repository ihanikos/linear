/* eslint-disable no-console */
 
import type { Importer, ImportResult, IssuePriority } from "../../types.ts";
import { gitlabClient } from "./client.ts";

// Linear API limits
const LINEAR_MAX_DESCRIPTION_LENGTH = 250000;
// Leave room for comments to be embedded by importIssues.ts
const MAX_COMMENT_LENGTH = 50000;

interface GitLabUser {
  id: number;
  username: string;
  name: string;
  email?: string;
  avatar_url?: string;
}

interface GitLabIssue {
  id: number;
  iid: number;
  title: string;
  description: string | null;
  state: "opened" | "closed";
  web_url: string;
  created_at: string;
  closed_at: string | null;
  due_date: string | null;
  weight: number | null;
  labels: string[];
  assignees: GitLabUser[];
  author: GitLabUser;
}

interface GitLabNote {
  id: number;
  body: string;
  author: GitLabUser;
  created_at: string;
  system: boolean;
}

interface GitLabProject {
  id: number;
  name: string;
  path: string;
  path_with_namespace: string;
}

/**
 * Import issues from GitLab using the REST API.
 */
export class GitLabApiImporter implements Importer {
  public constructor(token: string, projectPath: string, baseUrl: string = "https://gitlab.com") {
    this.token = token;
    this.projectPath = projectPath;
    this.baseUrl = baseUrl.replace(/\/$/, ""); // Remove trailing slash if present
  }

  public get name(): string {
    return "GitLab";
  }

  public get defaultTeamName(): string {
    // Extract project name from path (e.g., "group/project" -> "project")
    const parts = this.projectPath.split("/");
    return parts[parts.length - 1];
  }

  public import = async (): Promise<ImportResult> => {
    const client = gitlabClient({
      baseUrl: `${this.baseUrl}/api/v4`,
      token: this.token,
    });

    // Resolve project ID from project path
    const projectId = await this.resolveProjectId(client);
    console.log(`Found project ID: ${projectId}`);

    // Fetch all issues with pagination
    const issues = await this.fetchAllIssues(client, projectId);
    console.log(`Fetched ${issues.length} issues`);

    // Fetch comments for each issue
    const issuesWithNotes = await this.fetchNotesForIssues(client, projectId, issues);

    // Build the import result
    return this.buildImportResult(issuesWithNotes);
  };

  private resolveProjectId = async (client: ReturnType<typeof gitlabClient>): Promise<number> => {
    // URL-encode the project path for the API call
    const encodedPath = encodeURIComponent(this.projectPath);

    try {
      const response = await client<GitLabProject>(`/projects/${encodedPath}`);
      return response.data.id;
    } catch {
      throw new Error(
        `Unable to find GitLab project "${this.projectPath}". ` +
          `Make sure the project exists and your token has read_api scope.`
      );
    }
  };

  private fetchAllIssues = async (
    client: ReturnType<typeof gitlabClient>,
    projectId: number
  ): Promise<GitLabIssue[]> => {
    const allIssues: GitLabIssue[] = [];
    let page = 1;

    while (true) {
      try {
        const response = await client<GitLabIssue[]>(`/projects/${projectId}/issues`, {
          per_page: "100",
          page: page.toString(),
        });

        allIssues.push(...response.data);

        if (response.nextPage === null) {
          break;
        }
        page = response.nextPage;
      } catch (err) {
        console.error(`Error fetching issues page ${page}:`, err);
        break;
      }
    }

    return allIssues;
  };

  private fetchNotesForIssues = async (
    client: ReturnType<typeof gitlabClient>,
    projectId: number,
    issues: GitLabIssue[]
  ): Promise<(GitLabIssue & { notes: GitLabNote[] })[]> => {
    const results: (GitLabIssue & { notes: GitLabNote[] })[] = [];

    for (const issue of issues) {
      const notes = await this.fetchNotesForIssue(client, projectId, issue.iid);
      results.push({ ...issue, notes });
    }

    return results;
  };

  private fetchNotesForIssue = async (
    client: ReturnType<typeof gitlabClient>,
    projectId: number,
    issueIid: number
  ): Promise<GitLabNote[]> => {
    const allNotes: GitLabNote[] = [];
    let page = 1;

    while (true) {
      try {
        const response = await client<GitLabNote[]>(`/projects/${projectId}/issues/${issueIid}/notes`, {
          per_page: "100",
          page: page.toString(),
        });

        // Filter out system notes - only keep user comments
        const userNotes = response.data.filter(note => !note.system);
        allNotes.push(...userNotes);

        if (response.nextPage === null) {
          break;
        }
        page = response.nextPage;
      } catch (err) {
        console.error(`Error fetching notes for issue #${issueIid}:`, err);
        break;
      }
    }

    return allNotes;
  };

  private buildImportResult = (issues: (GitLabIssue & { notes: GitLabNote[] })[]): ImportResult => {
    const importData: ImportResult = {
      issues: [],
      labels: {},
      users: {},
      statuses: {},
    };

    // Collect all unique weights for normalization
    const weights = new Set<number>();
    for (const issue of issues) {
      if (issue.weight !== null && issue.weight !== undefined) {
        weights.add(issue.weight);
      }
    }
    const normalizedWeights = this.normalizeWeights(weights);

    for (const issue of issues) {
      // Add author to users
      this.addUser(importData, issue.author);

      // Add assignees to users
      for (const assignee of issue.assignees) {
        this.addUser(importData, assignee);
      }

      // Add comment authors to users
      for (const note of issue.notes) {
        this.addUser(importData, note.author);
      }

      // Add labels
      for (const labelName of issue.labels) {
        if (!importData.labels[labelName]) {
          importData.labels[labelName] = {
            name: labelName,
          };
        }
      }

      // Map issue status
      const status = issue.state === "closed" ? "Completed" : "Backlog";

      // Map comments (with truncation for very long comments)
      const comments = issue.notes.map(note => {
        const truncatedBody = this.truncateComment(note.body, issue.iid, issue.title, note.author);
        return {
          body: truncatedBody,
          userId: this.getUserId(note.author),
          createdAt: new Date(note.created_at),
        };
      });

      // Get first assignee's ID if available
      const assigneeId = issue.assignees.length > 0 ? this.getUserId(issue.assignees[0]) : undefined;

      importData.issues.push({
        title: issue.title,
        description: this.buildDescription(issue),
        status,
        assigneeId,
        priority: issue.weight !== null ? normalizedWeights.get(issue.weight) : undefined,
        labels: issue.labels,
        url: issue.web_url,
        comments,
        createdAt: new Date(issue.created_at),
        dueDate: issue.due_date ? new Date(issue.due_date) : undefined,
        completedAt: issue.closed_at ? new Date(issue.closed_at) : undefined,
      });
    }

    return importData;
  };

  private buildDescription = (issue: GitLabIssue): string => {
    const description = issue.description || "";
    const suffix = `\n\n[View original issue in GitLab](${issue.web_url})`;
    const truncationNoticeTemplate = `\n\n[Description truncated - original was XXXXXX characters]`;
    const maxDescriptionLength = LINEAR_MAX_DESCRIPTION_LENGTH - suffix.length - truncationNoticeTemplate.length;

    if (description.length > maxDescriptionLength) {
      const truncatedDescription = description.substring(0, maxDescriptionLength);
      const truncationNotice = `\n\n[Description truncated - original was ${description.length} characters]`;
      console.log(
        `Issue #${issue.iid} "${issue.title}": Description truncated from ${description.length} to ${maxDescriptionLength} characters`
      );
      return `${truncatedDescription}${truncationNotice}${suffix}`;
    }

    return `${description}${suffix}`;
  };

  private truncateComment = (body: string, issueIid: number, issueTitle: string, author: GitLabUser): string => {
    if (body.length <= MAX_COMMENT_LENGTH) {
      return body;
    }

    const truncationNotice = `\n\n[Comment truncated - original was ${body.length} characters]`;
    const truncatedBody = body.substring(0, MAX_COMMENT_LENGTH - truncationNotice.length);
    const authorName = author.name || author.username;
    console.log(
      `Issue #${issueIid} "${issueTitle}": Comment by "${authorName}" truncated from ${body.length} to ${MAX_COMMENT_LENGTH} characters`
    );
    return `${truncatedBody}${truncationNotice}`;
  };

  private getUserId = (user: GitLabUser): string => {
    // Use email as the user ID for matching to Linear users
    // Fall back to username if email is not available
    return user.email || user.username;
  };

  private addUser = (importData: ImportResult, user: GitLabUser): void => {
    const userId = this.getUserId(user);
    if (!importData.users[userId]) {
      importData.users[userId] = {
        name: user.name || user.username,
        email: user.email,
        avatarUrl: user.avatar_url,
      };
    }
  };

  /**
   * Map GitLab weights to Linear priority (0-4, where 1 is highest, 0 is no priority).
   * Higher GitLab weights map to higher Linear priority.
   */
  private normalizeWeights = (weights: Set<number>): Map<number, IssuePriority> => {
    const result: Map<number, IssuePriority> = new Map();

    if (weights.size === 0) {
      return result;
    }

    const sortedWeights = Array.from(weights).sort((a, b) => a - b);
    const max = sortedWeights[sortedWeights.length - 1];
    const min = sortedWeights[0];

    for (const weight of sortedWeights) {
      if (max === min) {
        // Handle single value - treat as medium priority
        result.set(weight, 2);
      } else {
        // Map higher weights to higher priority (lower number)
        // Linear: 1 = urgent, 2 = high, 3 = medium, 4 = low
        const normalized = Math.round(((max - weight) / (max - min)) * 3) + 1;
        result.set(weight, normalized as IssuePriority);
      }
    }

    return result;
  };

  // -- Private interface

  private token: string;
  private projectPath: string;
  private baseUrl: string;
}
