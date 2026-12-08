export type ProjectPhase =
  | "CLARIFICATION_INTERVIEW"
  | "DISCOVERY"
  | "GATE_1_REVIEW"
  | "ARCHITECTURE"
  | "GATE_2_REVIEW"
  | "COMPLETED";

export type Priority = "MUST_HAVE" | "SHOULD_HAVE" | "COULD_HAVE";

export type ValidationStatus = "PASSED" | "FAILED" | "WARNINGS";

export type DefectSeverity = "BLOCKING" | "WARNING";

export type HTTPMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type OnDeleteAction = "RESTRICT" | "CASCADE" | "SET NULL";

export interface GlossaryTerm {
  term: string;
  definition: string;
}

export interface ClarificationQA {
  question: string;
  answer?: string | null;
}

export interface Actor {
  id: string;
  name: string;
  description: string;
  permissions_summary: string[];
}

export interface Requirement {
  id: string;
  actor_id: string;
  title: string;
  description: string;
  priority: Priority;
  acceptance_criteria: string[];
}

export interface StateTransition {
  from_state: string;
  to_state: string;
  trigger_action: string;
  guard_condition?: string | null;
}

export interface Feature {
  id: string;
  upstream_ids: string[];
  module_name: string;
  name: string;
  description: string;
  happy_path: string[];
  edge_cases: string[];
  state_machine?: StateTransition[] | null;
}

export interface ColumnDefinition {
  name: string;
  data_type: string;
  is_primary_key: boolean;
  is_nullable: boolean;
  is_unique: boolean;
  is_pii: boolean;
}

export interface EntityRelationship {
  foreign_key_column: string;
  references_entity: string;
  references_column: string;
  on_delete: OnDeleteAction;
}

export interface DatabaseEntity {
  id: string;
  upstream_ids: string[];
  table_name: string;
  columns: ColumnDefinition[];
  relationships: EntityRelationship[];
  indexes: string[];
  sample_document_json?: string | null;
}

export interface DTOField {
  name: string;
  field_type: string;
  required: boolean;
  description: string;
}

export interface EndpointSpec {
  id: string;
  upstream_ids: string[];
  http_method: HTTPMethod;
  path: string;
  summary: string;
  allowed_actor_ids: string[];
  is_idempotent: boolean;
  request_dto_schema?: DTOField[] | null;
  response_dto_schema: DTOField[];
  request_example_json?: string | null;
  response_example_json?: string | null;
  error_codes: number[];
}

export interface ValidationDefect {
  rule_code: string;
  severity: DefectSeverity;
  target_agent: string;
  target_item_id?: string | null;
  message: string;
  suggested_fix: string;
}

export interface ValidationReport {
  gate_name: string;
  status: ValidationStatus;
  defects: ValidationDefect[];
  traceability_coverage_percent: number;
}

export interface ProjectBlueprintState {
  project_id: string;
  version: number;
  current_phase: ProjectPhase;
  created_at: string;
  user_initial_prompt: string;
  glossary: GlossaryTerm[];
  actors: Actor[];
  requirements: Requirement[];
  assumptions: string[];
  clarifying_questions: string[];
  clarification_qa: ClarificationQA[];
  clarification_completed: boolean;
  features: Feature[];
  database_entities: DatabaseEntity[];
  endpoints: EndpointSpec[];
  validation_reports: ValidationReport[];
  human_approved: boolean;
  human_feedback_notes?: string | null;
}

export interface ProjectRecord {
  _id?: string;
  projectId: string;
  title: string;
  userInitialPrompt?: string;
  currentPhase: ProjectPhase | string;
  currentVersion: number;
  activeCheckpoint: string | null;
  jobStatus?: "RUNNING" | "PAUSED_AT_CHECKPOINT" | "COMPLETED" | "FAILED";
  latestState?: ProjectBlueprintState;
  versions?: ProjectBlueprintState[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: unknown;
}
