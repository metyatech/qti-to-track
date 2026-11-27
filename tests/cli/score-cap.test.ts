import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { mockPublishToTrack, mockLoadSession } = vi.hoisted(() => ({
  mockPublishToTrack: vi.fn(),
  mockLoadSession: vi.fn(),
}));

vi.mock('../../src/publish/publisher.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/publish/publisher.js')>(
    '../../src/publish/publisher.js',
  );
  return { ...actual, publishToTrack: mockPublishToTrack };
});

vi.mock('../../src/cli/session.js', async () => {
  const actual = await vi.importActual<typeof import('../../src/cli/session.js')>(
    '../../src/cli/session.js',
  );
  return {
    ...actual,
    loadSession: (sessionPath?: string) => {
      mockLoadSession(sessionPath);
      return actual.loadSession(sessionPath);
    },
  };
});

const tempRoots: string[] = [];

describe('assessment score cap CLI path', () => {
  beforeEach(() => {
    vi.stubEnv('TRACK_TCM_APPSPACE', '');
    vi.stubEnv('TRACK_TCM_BASE_URL', '');
    vi.stubEnv('TRACK_TCM_COOKIE', '');
    vi.stubEnv('TRACK_TCM_AUTHORIZATION', '');
  });

  afterEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    for (const root of tempRoots.splice(0)) {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('loads a canonical package and passes the capped question footer to publish dry-run', async () => {
    const { qtiDir, root, sessionPath } = await createFixture('80');
    const outputPath = join(root, 'payload.json');
    mockPublishToTrack.mockResolvedValue({
      trackQuestionIds: [0],
      materialAction: 'dry-run',
    });

    await runCli(['payload', '--qti-dir', qtiDir, '--output', outputPath]);
    const payload = JSON.parse(await readFile(outputPath, 'utf8')) as {
      questions: Array<{ content: string }>;
    };
    expect(payload.questions[0]?.content).toContain('合計得点が80点を超えた場合は、評点を80点とします。');

    await runCli(['publish', '--qti-dir', qtiDir, '--session', sessionPath, '--no-track-map', '--no-material', '--json']);
    expect(mockPublishToTrack).toHaveBeenCalledTimes(1);
    expect(mockLoadSession.mock.calls.map(([path]) => path)).toEqual([sessionPath]);
    expect(mockPublishToTrack.mock.calls[0]?.[2][0]?.content).toContain(
      '合計得点が80点を超えた場合は、評点を80点とします。',
    );
    expect(mockPublishToTrack.mock.calls[0]?.[3]).toMatchObject({ dryRun: true, skipMaterial: true });
  });

  it('rejects an invalid canonical marker before publish is called', async () => {
    const { qtiDir, sessionPath } = await createFixture('0');
    const errors: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });

    try {
      const exitCode = await runCli(['publish', '--qti-dir', qtiDir, '--session', sessionPath, '--no-track-map', '--no-material', '--json']);
      expect(exitCode).toBe(1);
      expect(errors.join('\n')).toMatch(/SCORE_CAP/);
      expect(mockPublishToTrack).not.toHaveBeenCalled();
      expect(mockLoadSession.mock.calls.map(([path]) => path)).toEqual([sessionPath]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

async function createFixture(scoreCap: string): Promise<{ root: string; qtiDir: string; sessionPath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'qti-to-track-score-cap-'));
  tempRoots.push(root);
  const qtiDir = join(root, 'qti');
  const sessionPath = join(root, 'isolated-session.json');
  await mkdir(qtiDir, { recursive: true });
  await writeFile(sessionPath, '{}\n', 'utf8');
  await writeFile(join(qtiDir, 'assessment-test.xml'), `
    <qti-assessment-test xmlns="http://www.imsglobal.org/xsd/imsqtiasi_v3p0" identifier="CLI-CAP">
      <qti-outcome-declaration identifier="SCORE_CAP" cardinality="single" base-type="float"><qti-default-value><qti-value>${scoreCap}</qti-value></qti-default-value></qti-outcome-declaration>
      <qti-test-part><qti-assessment-section><qti-assessment-item-ref identifier="ITEM" href="item.xml"/></qti-assessment-section></qti-test-part>
    </qti-assessment-test>
  `, 'utf8');
  await writeFile(join(qtiDir, 'item.xml'), `
    <qti-assessment-item xmlns="http://www.imsglobal.org/xsd/imsqtiasi_v3p0" identifier="ITEM" title="CLI cap">
      <qti-item-body><p>Question</p><qti-extended-text-interaction response-identifier="RESPONSE"/><qti-rubric-block view="scorer"><p>[1] Criterion</p></qti-rubric-block></qti-item-body>
    </qti-assessment-item>
  `, 'utf8');
  return { root, qtiDir, sessionPath };
}

async function runCli(args: string[]): Promise<number | string | undefined> {
  vi.resetModules();
  const previousArgv = process.argv;
  const previousExitCode = process.exitCode;
  process.argv = [process.execPath, 'qti-to-track', ...args];
  process.exitCode = 0;
  try {
    await import('../../src/cli/index.js?score-cap');
    return process.exitCode;
  } finally {
    process.argv = previousArgv;
    process.exitCode = previousExitCode;
  }
}
