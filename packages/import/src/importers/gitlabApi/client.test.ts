import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { gitlabClient } from "./client.ts";

// Mock node-fetch
const mockFetch = vi.fn();
vi.mock("node-fetch", () => ({
  default: (...args: unknown[]) => mockFetch(...args),
}));

describe("gitlabClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const createMockResponse = (status: number, data: unknown, headers: Record<string, string> = {}) => ({
    status,
    statusText: status === 200 ? "OK" : "Error",
    ok: status >= 200 && status < 300,
    json: () => Promise.resolve(data),
    headers: {
      get: (name: string) => headers[name.toLowerCase()] || null,
    },
  });

  describe("successful requests", () => {
    it("makes authenticated requests with PRIVATE-TOKEN header", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(200, [{ id: 1 }], { "x-page": "1", "x-total-pages": "1" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "test-token" });
      await client("/projects/123/issues");

      expect(mockFetch).toHaveBeenCalledWith(
        "https://gitlab.com/api/v4/projects/123/issues",
        expect.objectContaining({
          method: "GET",
          headers: { "PRIVATE-TOKEN": "test-token" },
        })
      );
    });

    it("appends query parameters to URL", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(200, [], { "x-page": "1", "x-total-pages": "1" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });
      await client("/projects/123/issues", { per_page: "100", page: "2" });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://gitlab.com/api/v4/projects/123/issues?per_page=100&page=2",
        expect.any(Object)
      );
    });

    it("returns data with pagination info", async () => {
      const mockData = [{ id: 1, title: "Issue 1" }];
      mockFetch.mockResolvedValueOnce(createMockResponse(200, mockData, { "x-page": "1", "x-total-pages": "3" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });
      const result = await client("/projects/123/issues");

      expect(result.data).toEqual(mockData);
      expect(result.nextPage).toBe(2);
      expect(result.totalPages).toBe(3);
    });

    it("returns null nextPage on last page", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(200, [], { "x-page": "3", "x-total-pages": "3" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });
      const result = await client("/projects/123/issues");

      expect(result.nextPage).toBeNull();
    });
  });

  describe("error handling", () => {
    it("throws on 401 unauthorized", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(401, { error: "Unauthorized" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "bad-token" });

      await expect(client("/projects/123/issues")).rejects.toThrow(
        "Invalid GitLab API token. Please check your token and try again."
      );
    });

    it("throws on 404 not found", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(404, { error: "Not found" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });

      await expect(client("/projects/999/issues")).rejects.toThrow("GitLab resource not found: /projects/999/issues");
    });

    it("throws on other errors", async () => {
      mockFetch.mockResolvedValueOnce(createMockResponse(500, { error: "Server error" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });

      await expect(client("/projects/123/issues")).rejects.toThrow("GitLab API error: 500 Error");
    });
  });

  describe("rate limiting", () => {
    it("retries on 429 with Retry-After header", async () => {
      // First call returns 429, second succeeds
      mockFetch
        .mockResolvedValueOnce(createMockResponse(429, {}, { "retry-after": "2" }))
        .mockResolvedValueOnce(createMockResponse(200, [{ id: 1 }], { "x-page": "1", "x-total-pages": "1" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });

      const resultPromise = client("/projects/123/issues");

      // Fast-forward past the retry delay and flush promises
      await vi.advanceTimersByTimeAsync(2000);
      await vi.runAllTimersAsync();

      const result = await resultPromise;

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(result.data).toEqual([{ id: 1 }]);
    });

    it("uses default delay when Retry-After header is missing", async () => {
      mockFetch
        .mockResolvedValueOnce(createMockResponse(429, {}))
        .mockResolvedValueOnce(createMockResponse(200, [], { "x-page": "1", "x-total-pages": "1" }));

      const client = gitlabClient({ baseUrl: "https://gitlab.com/api/v4", token: "token" });

      const resultPromise = client("/projects/123/issues");

      // Default is 60 seconds - advance and flush
      await vi.advanceTimersByTimeAsync(60000);
      await vi.runAllTimersAsync();

      await resultPromise;

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("throws after max retries exceeded", async () => {
      // Always return 429
      mockFetch.mockResolvedValue(createMockResponse(429, {}, { "retry-after": "1" }));

      const client = gitlabClient({
        baseUrl: "https://gitlab.com/api/v4",
        token: "token",
        maxRetries: 2,
      });

      let caughtError: Error | null = null;
      const resultPromise = client("/projects/123/issues").catch(err => {
        caughtError = err;
      });

      // Advance through all retries (need to advance enough for each retry cycle)
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        await vi.runAllTimersAsync();
      }

      await resultPromise;

      expect(caughtError).not.toBeNull();
      expect(caughtError!.message).toBe("GitLab API rate limit exceeded. Max retries (2) reached.");
      expect(mockFetch).toHaveBeenCalledTimes(3); // Initial + 2 retries
    });
  });
});
