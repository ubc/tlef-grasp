jest.mock('mammoth', () => ({
  convertToHtml: jest.fn(),
  images: { imgElement: jest.fn(() => 'converter') },
}));
jest.mock('../../src/utils/structured-llm', () => ({ generateStructured: jest.fn() }));
jest.mock('../../src/utils/llm-provider', () => ({ getVisionModel: jest.fn(() => 'vision-model') }));

const mammoth = require('mammoth');
const { generateStructured } = require('../../src/utils/structured-llm');
const { DOCX_IMAGE_DESCRIPTION_PROMPT } = require('../../src/constants/app-constants');
const { parseDocx } = require('../../src/utils/docx-parser');

describe('parseDocx', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    generateStructured.mockReset();
    mammoth.convertToHtml.mockResolvedValue({
      value: '<p>Figure 2 costs $5 <img src="data:image/jpeg;base64,QUJD"></p><p>After.</p>',
    });
    generateStructured.mockResolvedValue({ content: '{"description":"A bar chart"}', usage: { totalTokens: 7 } });
  });

  afterEach(() => console.log.mockRestore());

  it('describes embedded images with the course prompt through the structured vision call', async () => {
    const result = await parseDocx(Buffer.from('docx'), 'Word image near: {contextText}', 'low');

    expect(generateStructured).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'Word image near: Figure 2 costs $5 ',
      images: [{ mimeType: 'image/jpeg', data: 'QUJD' }],
      operation: 'docx-image',
      effort: 'low',
      model: 'vision-model',
    }));
    expect(result.tokenUsage).toBe(7);
    expect(result.content).toContain('[Image Description: A bar chart]');
    expect(result.content).toContain('After.');
  });

  it('uses the default prompt when the course has none', async () => {
    await parseDocx(Buffer.from('docx'));

    const expected = DOCX_IMAGE_DESCRIPTION_PROMPT.replace('{contextText}', () => 'Figure 2 costs $5 ');
    expect(generateStructured.mock.calls[0][0].prompt).toBe(expected);
  });

  it('drops an image whose description fails rather than failing the document', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    generateStructured.mockRejectedValue(new Error('provider down'));

    const result = await parseDocx(Buffer.from('docx'));

    expect(result.content).not.toContain('Image Description');
    expect(result.content).toContain('After.');
    console.error.mockRestore();
  });
});
