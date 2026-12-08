import { Schema, model, type Document } from "mongoose";

export interface IProjectSnapshot extends Document {
  projectId: string;
  version: number;
  phase: string;
  state: Record<string, unknown>;
  createdAt: Date;
}

const projectSnapshotSchema = new Schema<IProjectSnapshot>({
  projectId: {
    type: String,
    required: true,
    index: true,
  },
  version: {
    type: Number,
    required: true,
  },
  phase: {
    type: String,
    required: true,
  },
  state: {
    type: Schema.Types.Mixed,
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

projectSnapshotSchema.index(
  { projectId: 1, version: 1, phase: 1 },
  { unique: true }
);

export const ProjectSnapshot = model<IProjectSnapshot>(
  "ProjectSnapshot",
  projectSnapshotSchema
);
