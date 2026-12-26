import { readPersonalList, writePersonalList } from "./personal-store";

export interface CanvasTemplate {
  id: string;
  name: string;
  /** Markdown, as the canvas itself is stored */
  text: string;
}

export const BUILT_IN_TEMPLATES: ReadonlyArray<CanvasTemplate> = [
  {
    id: "meeting",
    name: "Meeting notes",
    text: `# Meeting notes
**Date:**
**People:**
## Agenda
- Topic 1
- Topic 2
## Decisions
- 
## Action items
- [ ] Task (owner, due date)`,
  },
  {
    id: "project",
    name: "Project plan",
    text: `# Project plan
**Goal:**
**Owner:**
**Deadline:**
## Milestones
1. Design
2. Build
3. Test
4. Launch
## Tasks
- [ ] Task (owner, due date)
## Risks
- `,
  },
  {
    id: "standup",
    name: "Daily standup",
    text: `# Daily standup
## Done yesterday
- 
## Doing today
- 
## Blocked by
- `,
  },
  {
    id: "weekly",
    name: "Weekly report",
    text: `# Weekly report
**Week of:**
## Highlights
- 
## Numbers
- 
## Problems
- 
## Next week
- `,
  },
  {
    id: "bug",
    name: "Bug report",
    text: `# Bug report
**Page or feature:**
**How serious:**
## Steps to repeat it
1. 
## What should happen
- 
## What happens instead
- `,
  },
];

const NAME = "canvas_templates";

export function listMyTemplates(): CanvasTemplate[] {
  return readPersonalList<CanvasTemplate>(NAME);
}

export function saveMyTemplates(templates: CanvasTemplate[]): boolean {
  return writePersonalList(NAME, templates);
}
