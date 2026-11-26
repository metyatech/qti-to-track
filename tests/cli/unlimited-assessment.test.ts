import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { mockPublishToTrack, mockUploadImagesAndReplaceUrls } = vi.hoisted(() => ({
  mockPublishToTrack: vi.fn(),
  mockUploadImagesAndReplaceUrls: vi.fn(),
}));

vi.mock('../../src/publish/publisher.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/publish/publisher.js')>(
    '../../src/publish/publisher.js',
  );
  return { ...actual, publishToTrack: mockPublishToTrack };
});

vi.mock('../../src/generator/image-uploader.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/generator/image-uploader.js')>(
    '../../src/generator/image-uploader.js',
  );
  return { ...actual, uploadImagesAndReplaceUrls: mockUploadImagesAndReplaceUrls };
});

const tempRoots: string[] = [];

describe('unlimited assessment CLI option', () => {
  afterEach(async () => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    for (const root of tempRoots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('passes the selected duration through payload CLI and keeps legacy estimation when omitted', async () => {
    const { qtiDir, root } = await createFixture();
    const unlimitedPath = join(root, 'unlimited.json');
    const legacyPath = join(root, 'legacy.json');

    await runCli([
      'payload', '--qti-dir', qtiDir, '--output', unlimitedPath, '--unlimited-assessment',
    ]);
    await runCli(['payload', '--qti-dir', qtiDir, '--output', legacyPath]);

    const unlimitedPayload = JSON.parse(await readFile(unlimitedPath, 'utf8')) as {
      materialDraft: { basicTimeMinutes: number };
    };
    const legacyPayload = JSON.parse(await readFile(legacyPath, 'utf8')) as {
      materialDraft: { basicTimeMinutes: number };
    };
    expect(unlimitedPayload.materialDraft.basicTimeMinutes).toBe(90);
    expect(legacyPayload.materialDraft.basicTimeMinutes).toBe(2);
  });

  it('passes the actual material duration to publish dry-run in both option modes', async () => {
    const { qtiDir, root } = await createFixture();
    const sessionPath = join(root, 'isolated-session.json');
    await writeFile(sessionPath, '{}\n', 'utf8');
    mockPublishToTrack.mockResolvedValue({
      trackQuestionIds: [0, 0],
      materialAction: 'dry-run',
    });

    await runCli([
      'publish', '--qti-dir', qtiDir, '--session', sessionPath, '--no-track-map', '--json', '--unlimited-assessment',
    ]);
    await runCli([
      'publish', '--qti-dir', qtiDir, '--session', sessionPath, '--no-track-map', '--json',
    ]);

    expect(mockPublishToTrack).toHaveBeenCalledTimes(2);
    expect(mockPublishToTrack.mock.calls[0]?.[1].basicTimeMinutes).toBe(90);
    expect(mockPublishToTrack.mock.calls[1]?.[1].basicTimeMinutes).toBe(2);
    expect(mockPublishToTrack.mock.calls.every(([client]) => client === undefined)).toBe(true);
  });

  it('rejects a finite assessment before image upload or publish work', async () => {
    const { qtiDir, root } = await createFixture('180');
    const sessionPath = join(root, 'isolated-session.json');
    await writeFile(sessionPath, '{}\n', 'utf8');
    const stderr: string[] = [];
    const stdout: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderr.push(args.map(String).join(' '));
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      stdout.push(args.map(String).join(' '));
    });

    const exitCode = await runCli([
      'publish', '--qti-dir', qtiDir, '--session', sessionPath, '--no-track-map', '--json',
      '--unlimited-assessment', '--upload-images', '--appspace', 'test-appspace', '--cookie', 'sid=test',
    ]);

    expect(exitCode).toBe(1);
    expect(stderr.join('\n')).toMatch(/unlimitedAssessment.*finite assessment time/i);
    expect(stdout).toEqual([]);
    expect(mockUploadImagesAndReplaceUrls).not.toHaveBeenCalled();
    expect(mockPublishToTrack).not.toHaveBeenCalled();
  });
});

async function createFixture(testLimitSeconds?: string): Promise<{ root: string; qtiDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'qti-to-track-unlimited-assessment-'));
  tempRoots.push(root);
  const qtiDir = join(root, 'qti');
  await (await import('node:fs/promises')).mkdir(qtiDir, { recursive: true });
  const timeLimit = testLimitSeconds === undefined ? '' : `<timeLimits maxTime="${testLimitSeconds}" />`;
  await writeFile(join(qtiDir, 'assessment-test.xml'), `
    <assessmentTest identifier="CLI-TEST" title="CLI Test">
      <testPart identifier="TP-1">
        ${timeLimit}
        <assessmentSection identifier="SEC-1">
          <assessmentItemRef identifier="ITEM-1" href="item1.xml" />
          <assessmentItemRef identifier="ITEM-2" href="item2.xml" />
        </assessmentSection>
      </testPart>
    </assessmentTest>
  `, 'utf8');
  for (const identifier of ['ITEM-1', 'ITEM-2']) {
    await writeFile(join(qtiDir, `${identifier}.xml`), `
      <assessmentItem identifier="${identifier}" title="${identifier}">
        <itemBody><choiceInteraction responseIdentifier="RESPONSE"><simpleChoice identifier="A">A</simpleChoice></choiceInteraction></itemBody>
      </assessmentItem>
    `, 'utf8');
  }
  return { root, qtiDir };
}

async function runCli(args: string[]): Promise<number | string | undefined> {
  vi.resetModules();
  const previousArgv = process.argv;
  const previousExitCode = process.exitCode;
  process.argv = [process.execPath, 'qti-to-track', ...args];
  process.exitCode = 0;
  try {
    await import('../../src/cli/index.js?unlimited-assessment');
    return process.exitCode;
  } finally {
    process.argv = previousArgv;
    process.exitCode = previousExitCode;
  }
}
