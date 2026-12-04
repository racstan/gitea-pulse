// The parts of the Gitea API responses gitea-pulse reads (Gitea 1.2x, /api/v1).

export interface ApiRepo {
  id: number;
  name: string;
  full_name: string;
  owner?: { login: string };
  default_branch?: string;
  private?: boolean;
  archived?: boolean;
  has_actions?: boolean;
}

export interface ApiPullRequestRef {
  id?: number;
  number: number;
  head: { ref: string; sha?: string };
  base: { ref: string; sha?: string };
}

export interface ApiRun {
  id: number;
  run_number: number;
  run_attempt: number;
  previous_attempt_url?: string | null;
  display_title?: string;
  /** "ci.yml@refs/heads/main" or "ci.yml@refs/pull/12/head". */
  path: string;
  event: string;
  head_sha: string;
  status: string;
  conclusion?: string | null;
  pull_requests?: ApiPullRequestRef[] | null;
  created_at?: string | null;
  updated_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface ApiStep {
  name: string;
  number: number;
  status: string;
  conclusion?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface ApiJob {
  id: number;
  run_id: number;
  run_attempt: number;
  name: string;
  labels?: string[];
  head_sha: string;
  status: string;
  conclusion?: string | null;
  runner_id?: number | null;
  runner_name?: string | null;
  steps?: ApiStep[] | null;
  created_at?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface ApiWorkflow {
  id: string;
  name: string;
  path: string;
  state: string;
}

export interface ApiRunner {
  id: number;
  name: string;
  status?: string;
  labels?: Array<string | { name: string }>;
}
