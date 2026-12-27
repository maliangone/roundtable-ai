// Only preferences safe to apply to every new conversation belong here.
// Plaintext audit and project identity always require a per-discussion choice.
export interface DiscussionDefaults {
  quick: boolean;
  useSeatEffort: boolean;
  host: "auto" | "on" | "off";
  scoring: boolean;
  maskIdentities: boolean;
  useProjectMemory: boolean;
}

export const discussionDefaults: DiscussionDefaults = {
  quick: false,
  useSeatEffort: false,
  host: "auto",
  scoring: true,
  maskIdentities: false,
  useProjectMemory: true,
};
