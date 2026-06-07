/**
 * TypeScript types mirroring the CMMN 1.1 JSON schema ($defs).
 * Used for parsing and validating imported CaseDefinition JSON blobs.
 * All types map 1:1 to definitions in cmmn-1-1-model.json.
 */

// ─── Enums ────────────────────────────────────────────────────────────────────

export type PlanItemTransition =
  | 'create' | 'enable' | 'manualStart' | 'start'
  | 'disable' | 'reenable' | 'complete' | 'fault'
  | 'terminate' | 'exit' | 'suspend' | 'resume';

export type CaseFileItemTransition =
  | 'addChild' | 'addReference' | 'removeChild' | 'removeReference'
  | 'replace' | 'update' | 'delete' | 'create';

export type MultiplicityType = 'ZeroOrOne' | 'ExactlyOne' | 'ZeroOrMore' | 'OneOrMore';

export type PlanItemDefinitionType =
  | 'HumanTask' | 'CaseTask' | 'ProcessTask' | 'DecisionTask'
  | 'Stage' | 'Milestone' | 'TimerEventListener' | 'UserEventListener';

// ─── Top-level Definitions ────────────────────────────────────────────────────

export interface CmmnDefinitions {
  id?: string;
  name?: string;
  targetNamespace: string;
  expressionLanguage?: string;
  exporter?: string;
  exporterVersion?: string;
  caseModels?: CmmnCase[];
  caseFileItemDefinitions?: CaseFileItemDefinition[];
  processes?: ExternalProcess[];
  decisions?: ExternalDecision[];
  cmmndi?: CMMNDI;
}

export interface CmmnCase {
  id?: string;
  name?: string;
  casePlanModel: CasePlanModel;
  caseRoles?: CaseRole[];
  caseFile?: CmmnCaseFile;
  inputParameters?: CaseParameter[];
  outputParameters?: CaseParameter[];
}

export interface CasePlanModel {
  id?: string;
  name?: string;
  autoComplete?: boolean;
  planItems?: PlanItemDefinition[];
  sentries?: SentryDefinition[];
  planningTable?: PlanningTable;
}

// ─── Plan Item Definition ─────────────────────────────────────────────────────

export interface PlanItemDefinition {
  id: string;
  name?: string;
  type: PlanItemDefinitionType;
  isBlocking?: boolean;             // HumanTask
  autoComplete?: boolean;           // Stage
  planItems?: PlanItemDefinition[]; // Stage children
  sentries?: SentryDefinition[];
  entryCriteria?: EntryCriterion[];
  exitCriteria?: ExitCriterion[];
  planItemControl?: PlanItemControl;
  parameterMappings?: ParameterMapping[];
  decisionRef?: string;
  processRef?: string;
  caseRef?: string;
  timerExpression?: string;
}

export interface PlanItemControl {
  repetitionRule?: { condition?: string };
  requiredRule?: { condition?: string };
  manualActivationRule?: { condition?: string };
}

// ─── Sentries ─────────────────────────────────────────────────────────────────

export interface SentryDefinition {
  id: string;
  name?: string;
  onParts?: OnPartDefinition[];
  ifPart?: IfPartDefinition;
}

export type OnPartDefinition = PlanItemOnPartDefinition | CaseFileItemOnPartDefinition;

export interface PlanItemOnPartDefinition {
  type: 'PlanItemOnPart';
  sourceRef: string;               // PlanItemDefinition id
  standardEvent: PlanItemTransition;
}

export interface CaseFileItemOnPartDefinition {
  type: 'CaseFileItemOnPart';
  sourceRef: string;               // CaseFileItemDefinition id
  standardEvent: CaseFileItemTransition;
}

export interface IfPartDefinition {
  condition: string;               // FEEL expression
  contextRef?: string;
}

export interface EntryCriterion {
  id?: string;
  sentryRef: string;
}

export interface ExitCriterion {
  id?: string;
  sentryRef: string;
}

// ─── Case File ────────────────────────────────────────────────────────────────

export interface CmmnCaseFile {
  caseFileItems?: CaseFileItemDef[];
}

export interface CaseFileItemDef {
  id: string;
  name?: string;
  multiplicity?: MultiplicityType;
  definitionRef?: string;
}

export interface CaseFileItemDefinition {
  id: string;
  name?: string;
  definitionType?: string;
  structureRef?: string;
}

// ─── Supporting types ─────────────────────────────────────────────────────────

export interface CaseRole {
  id: string;
  name?: string;
}

export interface CaseParameter {
  id?: string;
  name?: string;
  bindingRef?: string;
}

export interface ParameterMapping {
  id?: string;
  sourceRef?: string;
  targetRef?: string;
  transformation?: string;
}

export interface PlanningTable {
  id?: string;
  tableItems?: TableItem[];
}

export interface TableItem {
  id?: string;
  name?: string;
}

export interface ExternalProcess {
  id: string;
  name?: string;
}

export interface ExternalDecision {
  id: string;
  name?: string;
}

// ─── CMMNDI ───────────────────────────────────────────────────────────────────

export interface CMMNDI {
  cmmnDiagrams?: CMMNDiagram[];
}

export interface CMMNDiagram {
  id?: string;
  cmmnElementRef?: string;
  cmmnShapes?: CMMNShape[];
  cmmnEdges?: CMMNEdge[];
}

export interface CMMNShape {
  id?: string;
  cmmnElementRef?: string;
  bounds?: Bounds;
}

export interface CMMNEdge {
  id?: string;
  cmmnElementRef?: string;
  waypoints?: Point[];
}

export interface Bounds { x: number; y: number; width: number; height: number; }
export interface Point  { x: number; y: number; }
