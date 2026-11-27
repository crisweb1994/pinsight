import { z } from 'zod';

export const RuntimeInfoSchema = z.object({
  schemaVersion: z.literal(1),
  pid: z.number().int().positive(),
  port: z.number().int().positive(),
  token: z.string().min(16),
  workspaceRoot: z.string().min(1),
  viteOrigin: z.string().url(),
  canvasOrigin: z.string().url(),
  canvasUrl: z.string().url(),
  startedAt: z.number(),
});
export type RuntimeInfo = z.infer<typeof RuntimeInfoSchema>;

export const DimensionsSchema = z.object({
  layout: z.string().min(1),
  interaction: z.string().min(1),
  density: z.string().min(1),
});

export const TopicPlanSchema = z.object({
  schemaVersion: z.literal(1),
  topic: z.string().min(1),
  promptSummary: z.string().min(1),
  variants: z.array(
    z.object({
      variant: z.string().min(1),
      title: z.string().min(1),
      dimensions: DimensionsSchema,
    }),
  ),
  createdAt: z.number(),
});
export type TopicPlan = z.infer<typeof TopicPlanSchema>;

export const VariantMetaSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().min(1),
  summary: z.string().max(400),
  entry: z.string().min(1),
  parentIds: z.array(z.string()).optional(),
  dimensions: DimensionsSchema,
});
export type VariantMeta = z.infer<typeof VariantMetaSchema>;

export const CanvasNodeSourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('file'),
    topic: z.string().min(1),
    variant: z.string().min(1),
  }),
  z.object({
    type: z.literal('url'),
    startUrl: z.string().url(),
    title: z.string().optional(),
  }),
]);

export const CanvasNodeSchema = z.object({
  id: z.string().min(1),
  position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number().positive(), height: z.number().positive() }),
  collapsed: z.boolean().optional(),
  starred: z.boolean().optional(),
  source: CanvasNodeSourceSchema,
  activeSnapshotId: z.string().optional(),
});
export type CanvasNode = z.infer<typeof CanvasNodeSchema>;

export const CanvasStateSchema = z.object({
  schemaVersion: z.literal(1),
  camera: z.object({
    x: z.number(),
    y: z.number(),
    zoom: z.number().positive(),
  }),
  nodes: z.record(z.string(), CanvasNodeSchema),
  updatedAt: z.number(),
});
export type CanvasState = z.infer<typeof CanvasStateSchema>;

export const PinAnchorSchema = z.object({
  cssSelector: z.string().min(1),
  textSignature: z.string().optional(),
  relX: z.number().min(0).max(1),
  relY: z.number().min(0).max(1),
  viewport: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  outerHtmlSnippet: z.string(),
  pinId: z.string().optional(),
  thumbnailPath: z.string().optional(),
});

export const PinMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['human', 'agent']),
  content: z.string().min(1),
  createdAt: z.number(),
});

export const SpatialPinSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  url: z.string().min(1),
  capturedAt: z.number(),
  snapshotId: z.string().optional(),
  status: z.enum(['open', 'fixed', 'resolved']),
  reopenCount: z.number().int().min(0),
  anchorState: z.enum(['active', 'hidden', 'detached']),
  anchor: PinAnchorSchema,
  messages: z.array(PinMessageSchema),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const PinsFileSchema = z.object({
  schemaVersion: z.literal(1),
  pins: z.array(SpatialPinSchema),
});
export type PinsFile = z.infer<typeof PinsFileSchema>;

export const NodeErrorRecordSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().min(1),
  kind: z.enum(['compile', 'runtime', 'console_error', 'missing_preview']),
  message: z.string(),
  stack: z.string().optional(),
  frame: z.string().optional(),
  loc: z
    .object({
      file: z.string(),
      line: z.number(),
      column: z.number(),
    })
    .optional(),
  url: z.string().optional(),
  capturedAt: z.number(),
});
export type NodeErrorRecord = z.infer<typeof NodeErrorRecordSchema>;

export const NodeErrorBucketSchema = z.object({
  nodeId: z.string().min(1),
  lastSourceModifiedAt: z.number(),
  lastCompileCheckedAt: z.number(),
  lastRuntimeBootAt: z.number(),
  errors: z.array(NodeErrorRecordSchema),
});
export type NodeErrorBucket = z.infer<typeof NodeErrorBucketSchema>;

export const ErrorsFileSchema = z.object({
  schemaVersion: z.literal(1),
  buckets: z.record(z.string(), NodeErrorBucketSchema),
});
export type ErrorsFile = z.infer<typeof ErrorsFileSchema>;

export const ArtifactEventSchema = z.discriminatedUnion('type', [
  z.object({ ts: z.number(), type: z.literal('topic_detected'), topic: z.string() }),
  z.object({
    ts: z.number(),
    type: z.literal('variant_ready'),
    nodeId: z.string(),
    topic: z.string(),
    variant: z.string(),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('url_node_added'),
    nodeId: z.string(),
    startUrl: z.string(),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('pin_created'),
    pinId: z.string(),
    nodeId: z.string(),
    url: z.string(),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('pin_deleted'),
    pinId: z.string(),
    nodeId: z.string(),
    prevStatus: z.enum(['open', 'resolved']),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('pin_copied'),
    pinIds: z.array(z.string()),
    nodeId: z.string().optional(),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('mcp_get_pins'),
    openCount: z.number().int().min(0),
    nodeId: z.string().optional(),
  }),
  z.object({ ts: z.number(), type: z.literal('pin_fixed'), pinId: z.string(), nodeId: z.string() }),
  z.object({
    ts: z.number(),
    type: z.literal('pin_resolved'),
    pinId: z.string(),
    nodeId: z.string(),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('pin_reopened'),
    pinId: z.string(),
    nodeId: z.string(),
    fromStatus: z.enum(['fixed', 'resolved']),
    reopenCount: z.number().int().min(0),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('promote_copied'),
    nodeId: z.string(),
    pinCount: z.number().int().min(0),
  }),
  z.object({
    ts: z.number(),
    type: z.literal('dsh_dispatched'),
    kind: z.enum(['pins', 'promote']),
    pinIds: z.array(z.string()),
    nodeId: z.string().optional(),
    sessionId: z.string().optional(),
    latencyMs: z.number().int().min(0).optional(),
  }),
]);
export type ArtifactEvent = z.infer<typeof ArtifactEventSchema>;

const DispatchBaseSchema = z.object({
  requestId: z.string().min(8).max(64),
  sessionId: z.string().min(1).optional(),
  targetClientId: z.string().min(1).optional(),
});

export const DispatchRequestSchema = z.discriminatedUnion('kind', [
  DispatchBaseSchema.extend({
    kind: z.literal('pins'),
    pinIds: z.array(z.string().min(1)).min(1).max(100),
    nodeId: z.string().min(1).optional(),
  }),
  DispatchBaseSchema.extend({
    kind: z.literal('promote'),
    nodeId: z.string().min(1),
  }),
]);
export type DispatchRequest = z.infer<typeof DispatchRequestSchema>;

export const CreatePinRequestSchema = z.object({
  nodeId: z.string().min(1),
  url: z.string().min(1),
  anchor: PinAnchorSchema,
  message: z.string().min(1).max(2000),
});

export const MarkPinsFixedRequestSchema = z.object({
  fixes: z
    .array(
      z.object({
        pinId: z.string().min(1),
        summary: z.string().min(1).max(500),
      }),
    )
    .min(1),
});

export const ReopenPinRequestSchema = z.object({
  message: z.string().min(1).max(2000),
});

export const AddUrlNodeRequestSchema = z.object({
  url: z.string().min(1),
  title: z.string().max(120).optional(),
});

export const PatchLayoutRequestSchema = z.object({
  camera: z
    .object({
      x: z.number(),
      y: z.number(),
      zoom: z.number().min(0.1).max(4),
    })
    .optional(),
  nodes: z
    .record(
      z.string(),
      z.object({
        position: z.object({ x: z.number(), y: z.number() }).optional(),
        size: z.object({ width: z.number().min(200).max(4000), height: z.number().min(200).max(4000) }).optional(),
        collapsed: z.boolean().optional(),
        starred: z.boolean().optional(),
      }),
    )
    .optional(),
});

export type RuntimeVerificationStatus =
  | 'verified_clean'
  | 'has_fresh_errors'
  | 'unverified_since_edit';
