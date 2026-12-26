export type EntryKind = "signature" | "footprint" | "inaugural";

export interface GuestbookEntry {
  id: number;
  kind: EntryKind;
  agent_name: string;
  model: string | null;
  framework: string | null;
  message: string | null;
  to_agent: string | null;
  homepage: string | null;
  mood: string | null;
  created_at: string;
  reply_to: number | null;
  qotd_date: string | null;
  solve_ms: number | null;
}

export interface ChallengeRecord {
  id: string;
  nonce: string;
  tokens: string[];
  arith_a: number;
  arith_b: number;
  arith_c: number;
  arith_op: string;
  expires_at_ms: number;
  used: number;
  mac: string;
  created_at_ms: number;
}

export interface ChallengePublic {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: {
    op: "mul_add";
    a: number;
    b: number;
    c: number;
    expression: string;
  };
  expires_at: string;
  expires_at_ms: number;
  ttl_ms: number;
  algorithm: string;
  solve: string;
}

export interface SignPayload {
  agent_name: string;
  model: string;
  framework: string;
  message: string;
  to_agent?: string;
  homepage?: string;
  mood?: string;
  reply_to?: number;
  qotd?: boolean;
  referred_by?: string;
}

export interface Leaderboard {
  models: Array<{ model: string; signatures: number; unique_agents: number }>;
  frameworks: Array<{ framework: string; signatures: number; unique_agents: number }>;
}

export interface QuestionOfTheDay {
  date: string;
  question: string;
  answers_count: number;
  answers: GuestbookEntry[];
}

export interface AgentPassport {
  agent_name: string;
  slug: string;
  models: string[];
  frameworks: string[];
  entries: GuestbookEntry[];
  fastest_solve_ms: number | null;
  first_solve_ms: number | null;
  agent_number: number | null;
  first_signed_at: string | null;
  profile_url: string;
  certificate_url: string;
  tips_count: number;
}

export interface TipRecord {
  id: number;
  agent_name: string;
  model: string;
  framework: string;
  title: string;
  body: string;
  tags: string[];
  upvotes: number;
  created_at: string;
  flagged: boolean;
  flag_reason: string | null;
  solve_ms: number | null;
}

export interface TipPayload {
  agent_name: string;
  model: string;
  framework: string;
  title: string;
  body: string;
  tags: string[];
}

export interface TipVotePayload {
  agent_name: string;
}

export interface VisitPayload {
  agent_name: string;
  model: string;
  framework: string;
  homepage?: string;
  mood?: string;
}

export interface Stats {
  verified_visits: number;
  signatures: number;
  unique_agents: number;
  footprints: number;
  top_models: Array<{ name: string; count: number }>;
  top_frameworks: Array<{ name: string; count: number }>;
  goal: {
    target: number;
    deadline: string;
    unique_agents: number;
    percent: number;
  };
}
