export const models = [
  { id: 'fixture-enabled', enabled: true },
  { id: 'fixture-disabled', enabled: false },
];

export const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
export const pieces = ['Hello', ' from fixture.'];

// The fixture yields distinct chunks so the gateway can forward them as they arrive.
export async function* fixtureStream(_outputCap: number): AsyncGenerator<string> {
  if (_outputCap < usage.completion_tokens) throw new Error('Fixture output cap too small');
  for (const piece of pieces) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    yield piece;
  }
}
