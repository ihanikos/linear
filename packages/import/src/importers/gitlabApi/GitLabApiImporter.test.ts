import { describe, it, expect, vi, beforeEach } from "vitest";
import { GitLabApiImporter } from "./GitLabApiImporter.ts";

// Mock the client module
vi.mock("./client.ts", () => ({
  gitlabClient: vi.fn(),
}));

import { gitlabClient } from "./client.ts";

const mockGitlabClient = vi.mocked(gitlabClient);

describe("GitLabApiImporter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createMockClient = (responses: Record<string, unknown>) => {
    return vi.fn().mockImplementation((endpoint: string) => {
      // Match endpoint patterns
      if (endpoint.includes("/projects/") && !endpoint.includes("/issues")) {
        return Promise.resolve({
          data: responses.project || {
            id: 123,
            name: "test-project",
            path: "test-project",
            path_with_namespace: "group/test-project",
          },
          nextPage: null,
          totalPages: 1,
        });
      }
      if (endpoint.match(/\/issues\/\d+\/notes/)) {
        return Promise.resolve({
          data: responses.notes || [],
          nextPage: null,
          totalPages: 1,
        });
      }
      if (endpoint.includes("/issues")) {
        return Promise.resolve({
          data: responses.issues || [],
          nextPage: null,
          totalPages: 1,
        });
      }
      return Promise.reject(new Error(`Unexpected endpoint: ${endpoint}`));
    });
  };

  describe("name and defaultTeamName", () => {
    it("returns 'GitLab' as name", () => {
      const importer = new GitLabApiImporter("token", "group/project");
      expect(importer.name).toBe("GitLab");
    });

    it("extracts project name from path for defaultTeamName", () => {
      const importer = new GitLabApiImporter("token", "group/my-project");
      expect(importer.defaultTeamName).toBe("my-project");
    });

    it("handles nested group paths", () => {
      const importer = new GitLabApiImporter("token", "org/team/subteam/project");
      expect(importer.defaultTeamName).toBe("project");
    });
  });

  describe("import", () => {
    it("fetches issues and maps them correctly", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Test Issue",
          description: "Issue description",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: "2024-02-01",
          weight: null,
          labels: ["bug", "urgent"],
          assignees: [],
          author: {
            id: 100,
            username: "testuser",
            name: "Test User",
            email: "test@example.com",
            avatar_url: "https://gitlab.com/avatar.png",
          },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]).toMatchObject({
        title: "Test Issue",
        status: "Backlog",
        labels: ["bug", "urgent"],
      });
      expect(result.issues[0].description).toContain("Issue description");
      expect(result.issues[0].description).toContain("[View original issue in GitLab]");
    });

    it("maps closed issues to Completed status", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Closed Issue",
          description: "",
          state: "closed",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: "2024-01-20T15:00:00Z",
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(result.issues[0].status).toBe("Completed");
      expect(result.issues[0].completedAt).toEqual(new Date("2024-01-20T15:00:00Z"));
    });

    it("fetches and filters comments (excludes system notes)", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue with comments",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "author", name: "Author", email: "author@test.com" },
        },
      ];

      const mockNotes = [
        {
          id: 1,
          body: "This is a user comment",
          author: { id: 2, username: "commenter", name: "Commenter", email: "commenter@test.com" },
          created_at: "2024-01-16T10:00:00Z",
          system: false,
        },
        {
          id: 2,
          body: "mentioned in commit abc123",
          author: { id: 3, username: "system", name: "System" },
          created_at: "2024-01-17T10:00:00Z",
          system: true, // This should be filtered out
        },
        {
          id: 3,
          body: "Another user comment",
          author: { id: 4, username: "another", name: "Another User", email: "another@test.com" },
          created_at: "2024-01-18T10:00:00Z",
          system: false,
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: mockNotes });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Should only have 2 comments (system note filtered out)
      expect(result.issues[0].comments).toHaveLength(2);
      expect(result.issues[0].comments?.[0].body).toBe("This is a user comment");
      expect(result.issues[0].comments?.[1].body).toBe("Another user comment");
    });

    it("collects users from authors, assignees, and commenters", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [
            {
              id: 2,
              username: "assignee",
              name: "Assignee User",
              email: "assignee@test.com",
              avatar_url: "https://avatar2.png",
            },
          ],
          author: {
            id: 1,
            username: "author",
            name: "Author User",
            email: "author@test.com",
            avatar_url: "https://avatar1.png",
          },
        },
      ];

      const mockNotes = [
        {
          id: 1,
          body: "Comment",
          author: {
            id: 3,
            username: "commenter",
            name: "Commenter User",
            email: "commenter@test.com",
            avatar_url: "https://avatar3.png",
          },
          created_at: "2024-01-16T10:00:00Z",
          system: false,
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: mockNotes });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Should have 3 users
      expect(Object.keys(result.users)).toHaveLength(3);
      expect(result.users["author@test.com"]).toEqual({
        name: "Author User",
        email: "author@test.com",
        avatarUrl: "https://avatar1.png",
      });
      expect(result.users["assignee@test.com"]).toEqual({
        name: "Assignee User",
        email: "assignee@test.com",
        avatarUrl: "https://avatar2.png",
      });
      expect(result.users["commenter@test.com"]).toEqual({
        name: "Commenter User",
        email: "commenter@test.com",
        avatarUrl: "https://avatar3.png",
      });
    });

    it("uses first assignee as assigneeId", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [
            { id: 1, username: "first", name: "First", email: "first@test.com" },
            { id: 2, username: "second", name: "Second", email: "second@test.com" },
          ],
          author: { id: 3, username: "author", name: "Author", email: "author@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(result.issues[0].assigneeId).toBe("first@test.com");
    });

    it("falls back to username when email is not available", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "nomail", name: "No Mail User" }, // No email
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(result.users.nomail).toEqual({
        name: "No Mail User",
        email: undefined,
        avatarUrl: undefined,
      });
    });

    it("collects labels", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue 1",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: ["bug", "priority::high"],
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
        {
          id: 2,
          iid: 2,
          title: "Issue 2",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/2",
          created_at: "2024-01-16T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: ["bug", "feature"], // 'bug' is duplicate
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(Object.keys(result.labels)).toHaveLength(3); // bug, priority::high, feature
      expect(result.labels.bug).toEqual({ name: "bug" });
      expect(result.labels["priority::high"]).toEqual({ name: "priority::high" });
      expect(result.labels.feature).toEqual({ name: "feature" });
    });
  });

  describe("weight to priority mapping", () => {
    it("normalizes weights to Linear priority scale (1-4)", async () => {
      const mockIssues = [
        // Weight 10 (highest) -> priority 1
        {
          id: 1,
          iid: 1,
          title: "High weight",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/g/p/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: 10,
          labels: [],
          assignees: [],
          author: { id: 1, username: "u", name: "U", email: "u@test.com" },
        },
        // Weight 1 (lowest) -> priority 4
        {
          id: 2,
          iid: 2,
          title: "Low weight",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/g/p/-/issues/2",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: 1,
          labels: [],
          assignees: [],
          author: { id: 1, username: "u", name: "U", email: "u@test.com" },
        },
        // Weight 5 (middle) -> priority ~2-3
        {
          id: 3,
          iid: 3,
          title: "Mid weight",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/g/p/-/issues/3",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: 5,
          labels: [],
          assignees: [],
          author: { id: 1, username: "u", name: "U", email: "u@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Higher weight = higher priority (lower number in Linear)
      expect(result.issues[0].priority).toBe(1); // weight 10
      expect(result.issues[1].priority).toBe(4); // weight 1
      expect(result.issues[2].priority).toBeGreaterThanOrEqual(2);
      expect(result.issues[2].priority).toBeLessThanOrEqual(3);
    });

    it("handles null weights", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "No weight",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/g/p/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "u", name: "U", email: "u@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      expect(result.issues[0].priority).toBeUndefined();
    });

    it("handles single weight value", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Only weight",
          description: "",
          state: "opened",
          web_url: "https://gitlab.com/g/p/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: 5,
          labels: [],
          assignees: [],
          author: { id: 1, username: "u", name: "U", email: "u@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Single weight defaults to medium priority (2)
      expect(result.issues[0].priority).toBe(2);
    });
  });

  describe("self-hosted GitLab", () => {
    it("uses custom base URL", async () => {
      const mockClient = createMockClient({ issues: [], notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project", "https://gitlab.mycompany.com");
      await importer.import();

      expect(mockGitlabClient).toHaveBeenCalledWith({
        baseUrl: "https://gitlab.mycompany.com/api/v4",
        token: "token",
      });
    });

    it("removes trailing slash from base URL", async () => {
      const mockClient = createMockClient({ issues: [], notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project", "https://gitlab.mycompany.com/");
      await importer.import();

      expect(mockGitlabClient).toHaveBeenCalledWith({
        baseUrl: "https://gitlab.mycompany.com/api/v4",
        token: "token",
      });
    });
  });

  describe("description length limits", () => {
    const LINEAR_MAX_DESCRIPTION_LENGTH = 250000;

    it("truncates issue description when GitLab description exceeds Linear limit", async () => {
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

      // Create a GitLab issue with description exceeding the limit
      const longDescription = "x".repeat(260000);

      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue with huge description",
          description: longDescription,
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: [] });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Description should be truncated to fit within limit
      expect(result.issues[0].description!.length).toBeLessThanOrEqual(LINEAR_MAX_DESCRIPTION_LENGTH);
      // Should include truncation notice
      expect(result.issues[0].description).toContain("[Description truncated - original was");
      // Should log truncation with issue title
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Issue #1 "Issue with huge description": Description truncated')
      );

      consoleSpy.mockRestore();
    });

    it("truncates comment body when it exceeds reasonable limit", async () => {
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

      // Create a very long comment
      const longCommentBody = "y".repeat(100000);

      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Issue with huge comment",
          description: "Short description",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
      ];

      const mockNotes = [
        {
          id: 1,
          body: longCommentBody,
          author: { id: 2, username: "commenter", name: "Commenter", email: "commenter@test.com" },
          created_at: "2024-01-16T10:00:00Z",
          system: false,
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: mockNotes });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Comment should be truncated
      const comment = result.issues[0].comments![0];
      expect(comment.body!.length).toBeLessThan(longCommentBody.length);
      expect(comment.body).toContain("[Comment truncated - original was");
      // Should log truncation with issue title and author name
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining('Issue #1 "Issue with huge comment": Comment by "Commenter" truncated')
      );

      consoleSpy.mockRestore();
    });

    it("preserves full content when within limits", async () => {
      const mockIssues = [
        {
          id: 1,
          iid: 1,
          title: "Normal issue",
          description: "Normal description",
          state: "opened",
          web_url: "https://gitlab.com/group/project/-/issues/1",
          created_at: "2024-01-15T10:00:00Z",
          closed_at: null,
          due_date: null,
          weight: null,
          labels: [],
          assignees: [],
          author: { id: 1, username: "user", name: "User", email: "user@test.com" },
        },
      ];

      const mockNotes = [
        {
          id: 1,
          body: "Short comment",
          author: { id: 2, username: "commenter", name: "Commenter", email: "commenter@test.com" },
          created_at: "2024-01-16T10:00:00Z",
          system: false,
        },
      ];

      const mockClient = createMockClient({ issues: mockIssues, notes: mockNotes });
      mockGitlabClient.mockReturnValue(mockClient);

      const importer = new GitLabApiImporter("token", "group/project");
      const result = await importer.import();

      // Should contain full description without truncation notice
      expect(result.issues[0].description).toContain("Normal description");
      expect(result.issues[0].description).not.toContain("truncated");
      // Comment should be intact
      expect(result.issues[0].comments![0].body).toBe("Short comment");
    });
  });
});
