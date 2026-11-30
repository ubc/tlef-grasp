jest.mock('../../src/utils/structured-llm', () => ({ generateStructured: jest.fn() }));
jest.mock('../../src/utils/llm-provider', () => ({ getVisionModel: jest.fn(() => 'vision-model') }));

const { generateStructured } = require('../../src/utils/structured-llm');
const { renderPromptTemplate, describeImage } = require('../../src/utils/image-description');

describe('renderPromptTemplate', () => {
  it('fills placeholders from the course template', () => {
    expect(renderPromptTemplate('Context: {contextText}', 'default', { contextText: 'cells' }))
      .toBe('Context: cells');
  });

  it('falls back to the default when the course template is blank or missing', () => {
    expect(renderPromptTemplate('   ', 'Default {contextText}', { contextText: 'x' })).toBe('Default x');
    expect(renderPromptTemplate(undefined, 'Default {contextText}', { contextText: 'x' })).toBe('Default x');
  });

  it('inserts values literally, even when they contain $ replacement patterns', () => {
    const contextText = "costs $5; $& and $' and $1 stay as written";
    expect(renderPromptTemplate('"{contextText}"', 'default', { contextText }))
      .toBe(`"${contextText}"`);
  });

  it('leaves placeholders it has no value for, and JSON braces, untouched', () => {
    expect(renderPromptTemplate('{unknown} {"description": "x"} {n}', 'default', { n: 3 }))
      .toBe('{unknown} {"description": "x"} 3');
  });
});

describe('describeImage', () => {
  beforeEach(() => generateStructured.mockReset());

  it('sends the prompt and image to the vision model under the given operation', async () => {
    generateStructured.mockResolvedValue({ content: '{"description":"A titration curve"}', usage: { totalTokens: 4 } });

    const result = await describeImage({ prompt: 'p', image: 'b64', operation: 'docx-image', effort: 'low' });

    expect(result).toEqual({ description: 'A titration curve', usage: { totalTokens: 4 } });
    expect(generateStructured).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'p',
      images: ['b64'],
      model: 'vision-model',
      operation: 'docx-image',
      effort: 'low',
      schemaName: 'image_description',
    }));
  });

  it('returns no description for an image the model calls decorative', async () => {
    generateStructured.mockResolvedValue({ content: '{"description":"decorative"}', usage: {} });
    await expect(describeImage({ prompt: 'p', image: 'b64', operation: 'pdf-page-image' }))
      .resolves.toEqual({ description: null, usage: {} });
  });

  it('takes a fenced or non-JSON reply as best it can', async () => {
    generateStructured.mockResolvedValueOnce({ content: '```json\n{"description":"fenced"}\n```', usage: {} });
    generateStructured.mockResolvedValueOnce({ content: 'plain text answer', usage: {} });
    await expect(describeImage({ prompt: 'p', image: 'b64', operation: 'x' })).resolves.toMatchObject({ description: 'fenced' });
    await expect(describeImage({ prompt: 'p', image: 'b64', operation: 'x' })).resolves.toMatchObject({ description: 'plain text answer' });
  });
});
