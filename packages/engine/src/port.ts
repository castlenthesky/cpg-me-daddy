// The CpgEngine port (C-CLI): the one surface a front door sees. C-CLI Q1 puts the contract types in
// @cpg/engine's public surface. Types only. Every C-CLI member is typed: identity, connect, index,
// watch, verify, inspect, schema, and (U5.2.1) read and doctor.
//
// The types live by consumer in port/*.ts (loop 13 decision 553). This file re-exports every one of them
// and declares none: import a type from here, and add a new one to its module and to the list below.

export type { StoreTarget, EngineSession } from './port/session';
export type {
  ConfigLayer,
  Provenanced,
  ConfigLayerInput,
  ConsumerSwitches,
  ResolvedConfig,
  CpgConfigInput,
} from './port/config';
export type {
  IndexConfig,
  IndexedFile,
  IndexRequest,
  IndexWalk,
  IndexReport,
  IndexPythonReport,
  PythonValidityReport,
  ReleaseValidity,
  FloorUnknown,
  PythonTargetReport,
  NewerSyntax,
  IndexProgress,
} from './port/index-run';
export type {
  CheckResult,
  CheckState,
  VerifyCheckId,
  VerifyReport,
  VerifyConfig,
} from './port/verify';
export type {
  RescanTrigger,
  WatchRequest,
  WatchFailure,
  WatchLatency,
  WatchEvent,
} from './port/watch';
export type {
  DoctorCheckId,
  DoctorCheck,
  DoctorReport,
  DoctorEnv,
  DoctorConfig,
} from './port/doctor';
export type { QueryResult, EngineFailure, CpgEngine } from './port/engine';
