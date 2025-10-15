#!/usr/bin/env node
/**
 * Trello to Obsidian Tasknotes Converter
 */
import fs from 'fs';
import path from 'path';

type TrelloList = { id: string; name: string };
type TrelloLabel = { id: string; name?: string };
type TrelloMember = { id: string; fullName?: string };
type TrelloChecklistItem = { name: string; state: string; pos: number };
type TrelloChecklist = { id: string; name: string; checkItems: TrelloChecklistItem[] };
type TrelloAction = { id: string; type: string; data: any; date: string; idMemberCreator?: string };
type TrelloCard = {
  id: string;
  name: string;
  desc?: string;
  closed?: boolean;
  idList?: string;
  idLabels?: string[];
  idMembers?: string[];
  idChecklists?: string[];
  due?: string | null;
};

type TrelloData = {
  name: string;
  lists: TrelloList[];
  labels: TrelloLabel[];
  members: TrelloMember[];
  checklists: TrelloChecklist[];
  actions: TrelloAction[];
  cards: TrelloCard[];
};

const STATUS_MAP: Record<string, string> = {
  'To Do': 'open',
  'Have candidate(s)': 'open',
  'Potential future blog posts': 'open',
  'Ideas/long-term maybe todos': 'open',
  'Future tech debt': 'open',
  'Future todo': 'open',
  'Todo for site launch': 'open',
  'Product plan': 'open',
  'Marketing plan': 'open',
  'Immediate next': 'open',
  'Bought': 'in-progress',
  'Arrived': 'in-progress',
  'Doing': 'in-progress',
  'Fitted': 'done',
  'Done': 'done',
};

const DEFAULT_STATUS = 'open';
const TASK_TAG = 'task';

function sanitizeFilename(name?: string): string {
  if (!name) return 'Untitled';
  return name.replace(/[\\/:"*?<>|]/g, '-').trim();
}

function formatDate(dateString?: string | null): string {
  if (!dateString) return '';
  return dateString.split('T')[0];
}

function cleanContent(content: string): string {
  let cleaned = content.replace(/\[(https?:\/\/[^\]]+)\]\(\1\)/g, '$1');
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  return cleaned;
}

function buildFrontmatter(front: Record<string, any>): string {
  let out = '---\n';
  for (const [key, value] of Object.entries(front)) {
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      out += `${key}:\n`;
      for (const item of value) {
        out += `  - "${String(item).replace(/"/g, '\\"')}"\n`;
      }
    } else if (value || value === 0) {
      out += `${key}: "${String(value).replace(/"/g, '\\"')}"\n`;
    }
  }
  out += '---\n\n';
  return out;
}

function usage(): void {
  console.error('Usage: node index.js <path_to_trello.json> <output_directory>');
  process.exit(1);
}

function main(argv: string[]): void {
  const args = argv.slice(2);
  if (args.length !== 2) {
    usage();
  }

  const [trelloJsonPath, outputDir] = args;

  let trelloData!: TrelloData;
  try {
    const fileContent = fs.readFileSync(trelloJsonPath, 'utf8');
    trelloData = JSON.parse(fileContent) as TrelloData;
  } catch (err: any) {
    console.error(`Error reading or parsing the JSON file: ${err?.message ?? err}`);
    process.exit(1);
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const listMap = new Map(trelloData.lists.map(list => [list.id, list.name]));
  const labelMap = new Map(trelloData.labels.map(label => [label.id, label.name]));
  const memberMap = new Map(trelloData.members.map(member => [member.id, member.fullName]));

  // Validate that every list name used by cards has a mapping in STATUS_MAP
  const usedListNames = new Set<string>();
  for (const card of trelloData.cards) {
    // Ignore closed cards for the unknown-list validation: they will be handled as done/cancelled
    if (card.closed) continue;
    const listName = listMap.get(card.idList || '');
    if (listName) usedListNames.add(listName);
  }

  const unknownLists: string[] = [];
  for (const name of usedListNames) {
    if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, name)) {
      unknownLists.push(name);
    }
  }
  if (unknownLists.length > 0) {
    console.error('Error: Found card(s) in list(s) with no status mapping:');
    unknownLists.forEach(n => console.error(` - ${n}`));
    process.exit(2);
  }

  let cardCount = 0;

  for (const card of trelloData.cards) {
    const cardListName = listMap.get(card.idList || '') || '';

    // Determine base status from list mapping
    const mapped = STATUS_MAP[cardListName] || DEFAULT_STATUS;
    // If the card is closed and the mapped status is not 'done', mark it as 'cancelled'
    const finalStatus = card.closed && mapped !== 'done' ? 'cancelled' : mapped;

    const frontmatter: Record<string, any> = {
      title: card.name,
      status: finalStatus,
      column: cardListName,
      tags: [TASK_TAG, trelloData.name, ...(card.idLabels || []).map(id => labelMap.get(id)).filter(Boolean)],
      projects: [],
      assignees: (card.idMembers || []).map(id => memberMap.get(id)).filter(Boolean),
    };
    if (card.due) frontmatter.due = formatDate(card.due);

    let noteContent = buildFrontmatter(frontmatter);

    if (card.desc) noteContent += `${card.desc}\n\n`;

    const checklists = (card.idChecklists || [])
      .map(id => trelloData.checklists.find(cl => cl.id === id))
      .filter(Boolean) as TrelloChecklist[];

    if (checklists.length > 0) {
      noteContent += '## Sub-tasks\n';
      for (const checklist of checklists) {
        if (checklist.name !== 'Checklist') {
          noteContent += `### ${checklist.name}\n`;
        }
        // Sort checklist items by pos to preserve Trello order
        const sortedItems = [...checklist.checkItems].sort((a, b) => a.pos - b.pos);
        for (const item of sortedItems) {
          noteContent += `- [${item.state === 'complete' ? 'x' : ' '}] ${item.name}\n`;
        }
      }
      noteContent += '\n';
    }

    const comments = trelloData.actions
      .filter(a => a.type === 'commentCard' && a.data?.card?.id === card.id)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    if (comments.length > 0) {
      noteContent += '## Comments\n';
      comments.forEach((comment, index) => {
        const author = memberMap.get(comment.idMemberCreator || '') || 'Unknown User';
        const date = formatDate(comment.date);
        noteContent += `**${author} (${date}):**\n${comment.data?.text ?? ''}\n`;
        if (index < comments.length - 1) noteContent += '\n---\n\n';
      });
    }

    const finalContent = cleanContent(noteContent.trim());
    const filename = `${sanitizeFilename(card.name)}.md`;
    const filePath = path.join(outputDir, filename);

    try {
      fs.writeFileSync(filePath, finalContent, 'utf8');
      cardCount++;
    } catch (err: any) {
      console.error(`Failed to write file ${filename}: ${err?.message ?? err}`);
    }
  }

  console.log('\nConversion complete.');
  console.log(`${cardCount} notes created in '${path.resolve(outputDir)}'.`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts')) {
  main(process.argv);
}
