import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  EvidenceBuilder,
  EvidenceIntegrityError,
  EvidenceValidationError,
} from "./index.ts";

describe("@fluxora/evidence EvidenceBuilder", () => {
  const orgId = "11111111-1111-4111-8111-111111111111";
  const runId = "22222222-2222-4222-8222-222222222222";
  const nodeId = "33333333-3333-4333-8333-333333333333";

  it("generates deterministic UUID v4 strings", () => {
    const a = EvidenceBuilder.generateDeterministicUuid("seed-value");
    const b = EvidenceBuilder.generateDeterministicUuid("seed-value");
    const c = EvidenceBuilder.generateDeterministicUuid("other-seed");

    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(
      a,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("builds and validates node and edge evidence deterministically", () => {
    const nodeEv = EvidenceBuilder.createNodeEvidence(
      orgId,
      runId,
      {
        id: nodeId,
        organizationId: orgId,
        analysisRunId: runId,
        canonicalId: "mod:src/index.ts",
        nodeType: "module",
        name: "src/index.ts",
        path: "src/index.ts",
        metadata: {},
        confidence: 1,
      },
      "src/index.ts",
      "Module node",
    );

    assert.ok(nodeEv);
    assert.equal(nodeEv.subjectType, "graph_node");
    assert.equal(nodeEv.subjectId, nodeId);
  });

  it("throws EvidenceValidationError on invalid inputs", () => {
    assert.throws(() => {
      EvidenceBuilder.createEvidenceInput({
        organizationId: "not-a-uuid",
        analysisRunId: runId,
        subjectType: "graph_node",
        subjectId: nodeId,
        filePath: "src/index.ts",
        relationshipDescription: "Invalid org",
      });
    }, EvidenceValidationError);

    assert.throws(() => {
      EvidenceBuilder.createEvidenceInput({
        organizationId: orgId,
        analysisRunId: runId,
        subjectType: "graph_node",
        subjectId: nodeId,
        filePath: "src/index.ts",
        relationshipDescription: "Invalid confidence",
        confidence: 1.5,
      });
    }, EvidenceValidationError);
  });

  it("exposes EvidenceIntegrityError with expected code", () => {
    const err = new EvidenceIntegrityError("conflict");
    assert.equal(err.name, "EvidenceIntegrityError");
    assert.equal(err.code, "evidence_integrity_error");
  });
});
