import type {
  ParsedChoice,
  ParsedQtiItem,
  ParsedQtiPackage,
  TrackMaterialDraft,
} from '../types.js';
import { validateScoreCap } from 'qti-xml-core';
import type {
  TrackBlankPayload,
  TrackChoicePayload,
  TrackQuestionPayload,
} from '@metyatech/track-tcm-api-client';

const DEFAULT_ITEM_TIME_LIMIT_SECONDS = 60;

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function toQuestionKind(item: ParsedQtiItem): 1 | 2 | 3 {
  if (item.interactionType === 'choice') {
    return 1;
  }

  if (item.interactionType === 'text-entry') {
    return 2;
  }

  return 3;
}

function assertTrackSafeClozeBlanks(item: ParsedQtiItem): void {
  const unsafeIndex = item.blanks.findIndex((blank) => blank.answer.includes(';'));
  if (unsafeIndex < 0) return;

  throw new Error(
    `QTI item ${item.identifier} cloze blank ${unsafeIndex + 1} contains ';'. ` +
      `Track result CSV uses semicolons as blank separators, so keep semicolons outside text-entry interactions.`,
  );
}

function toTrackBlankPayload(blank: ParsedQtiItem['blanks'][number]): TrackBlankPayload {
  return {
    answer: blank.answer,
    kind: blank.kind,
    caseSensitive: false,
  };
}

function toTrackChoicePayload(choice: ParsedChoice, correctResponses: Set<string>): TrackChoicePayload {
  return {
    content: choice.text,
    correct: correctResponses.has(choice.identifier),
  };
}

function toPlaceholder(blank: ParsedQtiItem['blanks'][number]): string {
  if (blank.answer.length === 0) {
    return '${}';
  }

  return blank.kind === 'regex' ? `\${/${blank.answer}/}` : `\${${blank.answer}}`;
}

function ensureClozePlaceholders(content: string, blanks: ParsedQtiItem['blanks']): string {
  if (blanks.length === 0) {
    return content;
  }

  if (/\$\{[^}]*\}/.test(content)) {
    return content;
  }

  const placeholders = blanks.map(toPlaceholder).join(' ');
  return content.length > 0 ? `${content}\n${placeholders}` : placeholders;
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;');
}

function rubricToHtmlParagraph(rubric: string, examples: readonly string[] = []): string {
  const text = rubric.replace(/\[(\d+)\]/gu, '[$1点]');
  const paragraph = `<p>${escapeHtmlText(text).replace(/\r?\n/gu, '<br />')}</p>`;
  if (examples.length === 0) {
    return paragraph;
  }

  const listItems = examples.map((example) => `<li>${escapeHtmlText(example)}</li>`).join('');
  return [
    '<div>',
    paragraph,
    '<ul>',
    '<li>具体例（これらに限らない）',
    `<ul>${listItems}</ul>`,
    '</li>',
    '</ul>',
    '</div>',
  ].join('\n');
}

function formatMaxScore(maxScore: number): string {
  return Number.isInteger(maxScore) ? String(maxScore) : String(maxScore);
}

function buildScoringFooter(item: ParsedQtiItem, scoreCap?: number): string | undefined {
  if (scoreCap !== undefined) {
    validateScoreCap(scoreCap);
  }

  const rubric = item.scorerRubric
    .map((line, index) => ({
      line: line.trim(),
      examples: item.scorerRubricExamples?.[index] ?? [],
    }))
    .filter(({ line }) => line.length > 0)
    .map(({ line, examples }) => rubricToHtmlParagraph(line, examples))
    .join('\n');
  const maxScore = item.maxScore === undefined ? undefined : formatMaxScore(item.maxScore);
  if (rubric.length === 0 && maxScore === undefined && scoreCap === undefined) {
    return undefined;
  }

  const summary = maxScore === undefined
    ? '採点基準'
    : `採点基準（最大点: ${maxScore}点）`;
  const bodyParts = rubric.length > 0
    ? [rubric]
    : maxScore === undefined
      ? []
      : [`<p>${escapeHtmlText(`最大点: ${maxScore}点`)}</p>`];
  if (scoreCap !== undefined) {
    const notice = `合計得点が${scoreCap}点を超えた場合は、評点を${scoreCap}点とします。`;
    bodyParts.push(`<p>${escapeHtmlText(notice)}</p>`);
  }
  const body = bodyParts.join('\n');

  return [
    '<details>',
    `<summary><strong>${summary}</strong></summary>`,
    '',
    body,
    '',
    '</details>',
  ].join('\n');
}

function appendScoringFooter(content: string, item: ParsedQtiItem, scoreCap?: number): string {
  const footer = buildScoringFooter(item, scoreCap);
  if (footer === undefined) {
    return content;
  }

  return [content.trimEnd(), '<hr />', footer].filter((value) => value.length > 0).join('\n\n');
}

function estimateItemTimeLimitSeconds(item: ParsedQtiItem): number {
  if (isPositiveFiniteNumber(item.timeLimitSeconds)) {
    return item.timeLimitSeconds;
  }

  return DEFAULT_ITEM_TIME_LIMIT_SECONDS;
}

function estimateMaterialTimeLimitSeconds(parsed: ParsedQtiPackage): number {
  if (isPositiveFiniteNumber(parsed.assessment.timeLimitSeconds)) {
    return parsed.assessment.timeLimitSeconds;
  }

  return parsed.items.reduce((sum, item) => sum + estimateItemTimeLimitSeconds(item), 0);
}

function toQuestionPayload(item: ParsedQtiItem, scoreCap?: number): TrackQuestionPayload {
  if (scoreCap !== undefined) {
    validateScoreCap(scoreCap);
  }

  if (item.interactionType === 'text-entry') {
    assertTrackSafeClozeBlanks(item);
  }

  const content = appendScoringFooter(
    item.interactionType === 'text-entry'
      ? ensureClozePlaceholders(item.prompt, item.blanks)
      : item.prompt,
    item,
    scoreCap,
  );
  const basePayload: TrackQuestionPayload = {
    title: item.title,
    questionKind: toQuestionKind(item),
    status: 2,
    content,
    howToSolve: item.feedback.join('\n').trim(),
    quizCategories: [99],
    availableApps: ['training'],
  };

  if (item.interactionType === 'choice') {
    const correctResponses = new Set(item.correctResponses);
    return {
      ...basePayload,
      choices: item.choices.map((choice) => toTrackChoicePayload(choice, correctResponses)),
    };
  }

  if (item.interactionType === 'text-entry') {
    return {
      ...basePayload,
      blanks: item.blanks.map(toTrackBlankPayload),
    };
  }

  return basePayload;
}

export interface TrackPayloadOptions {
  materialType?: string;
  materialTitle?: string;
  unlimitedAssessment?: boolean;
}

export function toTrackPayloads(parsed: ParsedQtiPackage, options: TrackPayloadOptions = {}): {
  materialDraft: TrackMaterialDraft;
  questions: TrackQuestionPayload[];
} {
  const scoreCap = parsed.assessment.scoreCap;
  if (scoreCap !== undefined) {
    validateScoreCap(scoreCap);
  }

  if (options.unlimitedAssessment && isPositiveFiniteNumber(parsed.assessment.timeLimitSeconds)) {
    throw new Error(
      'unlimitedAssessment conflicts with finite assessment time; remove the flag or the assessment time limit.',
    );
  }
  const questions = parsed.items.map((item, index) =>
    toQuestionPayload(item, index === 0 ? scoreCap : undefined),
  );
  const totalSeconds = options.unlimitedAssessment
    ? 90 * 60
    : estimateMaterialTimeLimitSeconds(parsed);

  const materialDraft: TrackMaterialDraft = {
    title: options.materialTitle ?? parsed.assessment.title ?? parsed.assessment.identifier,
    style: 1,
    status: 2,
    language: 'ja',
    basicTimeMinutes: Math.max(1, Math.ceil(totalSeconds / 60)),
    difficulty: 1,
    questionKeys: parsed.items.map((item) => item.identifier),
    materialTypes: [options.materialType ?? 'others'],
    availableApps: ['training'],
  };

  return {
    materialDraft,
    questions,
  };
}
