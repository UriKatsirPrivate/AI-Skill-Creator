export interface TriggerTestCase {
  prompt: string;
  shouldTrigger: boolean;
  reason?: string;
}

export interface SkillArtifacts {
  skillName: string;
  folderStructure: { path: string; type: string }[];
  skillMdContent: string;
  optionalArtifacts: { filePath: string; content: string }[];
  samplePromptText: string;
  triggerTests: TriggerTestCase[];
  evalChecklist: string[];
  messageToUser: string;
}

export interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  artifacts?: SkillArtifacts;
  validationWarnings?: string[];
}
