import inquirer from "inquirer";
import type { Importer } from "../../types.ts";
import { GitLabApiImporter } from "./GitLabApiImporter.ts";

export const gitlabApiImport = async (): Promise<Importer> => {
  const answers = await inquirer.prompt<GitLabApiImportAnswers>(questions);

  const baseUrl = answers.gitlabBaseUrl || "https://gitlab.com";
  return new GitLabApiImporter(answers.gitlabApiToken, answers.projectPath, baseUrl);
};

interface GitLabApiImportAnswers {
  gitlabApiToken: string;
  projectPath: string;
  gitlabBaseUrl?: string;
}

const questions = [
  {
    type: "input",
    name: "gitlabApiToken",
    message:
      "Input your GitLab personal access token (https://gitlab.com/-/user_settings/personal_access_tokens with read_api scope)",
  },
  {
    type: "input",
    name: "projectPath",
    message: 'Enter the GitLab project path (e.g., "group/project" or "group/subgroup/project")',
  },
  {
    type: "input",
    name: "gitlabBaseUrl",
    message: "GitLab instance URL (press Enter for gitlab.com)",
    default: "https://gitlab.com",
  },
];
