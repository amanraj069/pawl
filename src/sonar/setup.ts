// One time setup of the local SonarQube: the candidates profile and the two projects the crew uses.
// Safe to run again: it only adds what is missing and never changes a profile that already exists.

import { SonarApiError, type QualityProfile } from "./client.ts";

export const CANDIDATES_PROFILE = "Pawl candidates";
export const SETUP_LANGUAGE = "ts";

/** The SonarQube calls setup needs. WebApiSource has them all. */
export interface SetupServer {
  status(): Promise<string>;
  qualityProfiles(language: string): Promise<QualityProfile[]>;
  ensureProfile(name: string, language: string): Promise<string>;
  setProfileParent(language: string, profile: string, parent: string): Promise<void>;
  activeRules(profileKey: string): Promise<string[]>;
  setRuleActive(profileKey: string, rule: string, active: boolean): Promise<void>;
  projectExists(key: string): Promise<boolean>;
  createProject(key: string, name: string): Promise<void>;
  bindProfile(language: string, profile: string, project: string): Promise<void>;
}

export interface SetupInput {
  readonly server: SetupServer;
  /** Rule keys from sonar/candidates.yaml. */
  readonly candidates: readonly string[];
  /** The candidates project and the verify project. */
  readonly projects: readonly string[];
  readonly out: (line: string) => void;
}

export interface SetupResult {
  readonly profileCreated: boolean;
  readonly parent: string | null;
  readonly activated: readonly string[];
  /** Candidate rules this SonarQube does not have, so the planner never sees violations for them. */
  readonly missing: readonly string[];
  readonly projectsCreated: readonly string[];
}

export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupError";
  }
}

/** The plain reason for a failed SonarQube write, with what to do about it. */
function explain(error: unknown, what: string): never {
  if (error instanceof SonarApiError && (error.status === 401 || error.status === 403)) {
    throw new SetupError(
      `SonarQube refused to ${what}. SONAR_LOCAL_TOKEN needs the Administer System and Administer Quality Profiles permissions. ` +
        "Make it a user token of an admin account under My Account, Security",
    );
  }
  throw error;
}

/** Runs one SonarQube call and turns a refusal into a plain reason. */
async function guarded<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    return explain(error, what);
  }
}

/** The profile a new candidates profile inherits from: the server's default built in one, else "Sonar way". */
function parentFor(profiles: readonly QualityProfile[]): QualityProfile | undefined {
  return profiles.find((p) => p.isBuiltIn && p.isDefault) ?? profiles.find((p) => p.isBuiltIn && p.name === "Sonar way");
}

interface ProfileStep {
  readonly key: string;
  readonly created: boolean;
  readonly parent: string | null;
}

/** The candidates profile, made only when missing. An existing one keeps its parent and its rules. */
async function candidatesProfile(server: SetupServer, out: (line: string) => void): Promise<ProfileStep> {
  const profiles = await server.qualityProfiles(SETUP_LANGUAGE);
  const existing = profiles.find((p) => p.name === CANDIDATES_PROFILE);
  if (existing !== undefined) {
    out(`The ${CANDIDATES_PROFILE} profile is already there, left as it is apart from missing candidate rules`);
    return { key: existing.key, created: false, parent: existing.parentName };
  }
  const key = await guarded("create a quality profile", () => server.ensureProfile(CANDIDATES_PROFILE, SETUP_LANGUAGE));
  const base = parentFor(profiles);
  if (base === undefined) {
    out(`Created the ${CANDIDATES_PROFILE} profile`);
    return { key, created: true, parent: null };
  }
  await guarded("set the profile parent", () => server.setProfileParent(SETUP_LANGUAGE, CANDIDATES_PROFILE, base.name));
  out(`Created the ${CANDIDATES_PROFILE} profile, inheriting every rule of ${base.name}`);
  return { key, created: true, parent: base.name };
}

/** Turns on each candidate rule that is off. Rules the server does not have are listed, not fatal. */
async function candidateRules(server: SetupServer, key: string, candidates: readonly string[]): Promise<{ activated: string[]; missing: string[] }> {
  const active = new Set(await server.activeRules(key));
  const activated: string[] = [];
  const missing: string[] = [];
  for (const rule of candidates.filter((r) => !active.has(r))) {
    try {
      await server.setRuleActive(key, rule, true);
      activated.push(rule);
    } catch (error) {
      // SonarQube answers 400 or 404 for a rule it does not have, for example one only paid editions ship.
      if (!(error instanceof SonarApiError && (error.status === 400 || error.status === 404))) explain(error, "turn on a candidate rule");
      missing.push(rule);
    }
  }
  return { activated, missing };
}

/** Creates each missing project and makes it use the candidates profile. */
async function projectsWithProfile(server: SetupServer, projects: readonly string[], out: (line: string) => void): Promise<string[]> {
  const created: string[] = [];
  for (const project of projects) {
    if (!(await guarded("list projects", () => server.projectExists(project)))) {
      await guarded("create a project", () => server.createProject(project, project));
      created.push(project);
      out(`Created the project ${project}`);
    }
    await guarded("bind the profile to a project", () => server.bindProfile(SETUP_LANGUAGE, CANDIDATES_PROFILE, project));
    out(`${project} uses the ${CANDIDATES_PROFILE} profile`);
  }
  return created;
}

export async function setupLocalSonar(input: SetupInput): Promise<SetupResult> {
  const { server, out } = input;
  const status = await server.status();
  if (status !== "UP") throw new SetupError(`The local SonarQube is ${status}, not UP. Wait for it to start, then run this again`);

  const profile = await candidatesProfile(server, out);
  const { activated, missing } = await candidateRules(server, profile.key, input.candidates);
  out(`Candidate rules: ${input.candidates.length - activated.length - missing.length} already on, ${activated.length} turned on`);
  if (missing.length > 0) out(`Not on this SonarQube, so never planned: ${missing.join(", ")}`);
  const projectsCreated = await projectsWithProfile(server, input.projects, out);
  return { profileCreated: profile.created, parent: profile.parent, activated, missing, projectsCreated };
}
