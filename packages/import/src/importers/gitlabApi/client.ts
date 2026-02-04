/* eslint-disable no-console */
 
import fetch from "node-fetch";

export interface GitLabClientOptions {
  baseUrl: string;
  token: string;
  maxRetries?: number;
}

export interface PaginatedResponse<T> {
  data: T;
  nextPage: number | null;
  totalPages: number | null;
}

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_SECONDS = 60;

/**
 * Sleep for a specified number of milliseconds.
 */
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Simple GitLab REST API client with authentication, pagination, and rate limiting support.
 */
export const gitlabClient = (options: GitLabClientOptions) => {
  const { baseUrl, token, maxRetries = DEFAULT_MAX_RETRIES } = options;

  return async <T>(endpoint: string, params?: Record<string, string>): Promise<PaginatedResponse<T>> => {
    const url = new URL(`${baseUrl}${endpoint}`);
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        url.searchParams.append(key, value);
      });
    }

    let retries = 0;

    while (true) {
      const res = await fetch(url.toString(), {
        method: "GET",
        headers: {
          "PRIVATE-TOKEN": token,
        },
      });

      if (res.status === 401) {
        throw new Error("Invalid GitLab API token. Please check your token and try again.");
      }

      if (res.status === 404) {
        throw new Error(`GitLab resource not found: ${endpoint}`);
      }

      // Handle rate limiting (429 Too Many Requests)
      if (res.status === 429) {
        if (retries >= maxRetries) {
          throw new Error(`GitLab API rate limit exceeded. Max retries (${maxRetries}) reached.`);
        }

        // Parse Retry-After header (seconds to wait)
        const retryAfter = parseInt(res.headers.get("retry-after") || "", 10);
        const delaySeconds = isNaN(retryAfter) ? DEFAULT_RETRY_DELAY_SECONDS : retryAfter;

        console.log(
          `Rate limited by GitLab API. Waiting ${delaySeconds} seconds before retry ${retries + 1}/${maxRetries}...`
        );
        await sleep(delaySeconds * 1000);
        retries++;
        continue;
      }

      if (!res.ok) {
        throw new Error(`GitLab API error: ${res.status} ${res.statusText}`);
      }

      const data = (await res.json()) as T;

      // Parse pagination headers
      const currentPage = parseInt(res.headers.get("x-page") || "1", 10);
      const totalPages = parseInt(res.headers.get("x-total-pages") || "1", 10);
      const nextPage = currentPage < totalPages ? currentPage + 1 : null;

      return {
        data,
        nextPage,
        totalPages,
      };
    }
  };
};
