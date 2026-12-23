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
