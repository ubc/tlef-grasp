// Vision-model descriptions of images found while parsing a document.
//
// PDF, Word and PowerPoint parsing each send images to the vision model with
// their own prompt — editable per course in Settings — but the call, the reply
// handling and the "decorative" check are the same for all three, so they live
// here.

const { generateStructured } = require("./structured-llm");
const { getVisionModel } = require("./llm-provider");
const { IMAGE_DESCRIPTION_SCHEMA } = require("../constants/llm-schemas");

/**
 * Fill a prompt template's {placeholders}.
 *
 * A blank or missing template falls back to the default, so a course that
 * cleared the prompt in Settings still gets a working one. Values are inserted
 * with a function replacer: a string replacement would treat `$&`, `$'` and
 * friends in the value as special patterns, and page text with a `$` in it
 * (prices, LaTeX) is common. Placeholders with no value are left as written.
 *
 * @param {string} [template] The course's prompt.
 * @param {string} fallback The default prompt.
 * @param {Object<string, *>} vars Values keyed by placeholder name.
 * @returns {string}
 */
function renderPromptTemplate(template, fallback, vars = {}) {
  const source = typeof template === "string" && template.trim() ? template : fallback;
  return source.replace(/\{(\w+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null
      ? String(vars[name])
      : match
  );
}

/**
 * Read the description out of the model's reply. The schema constrains the
 * reply on every provider, but a reply wrapped in code fences, or one that is
 * not JSON at all, is still taken as best it can be.
 */
function parseDescription(rawContent) {
  try {
    const cleanContent = (rawContent || "{}")
      .replace(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/g, "$1")
      .trim();
    return JSON.parse(cleanContent).description || "";
  } catch {
    return rawContent || "";
  }
}

/**
 * Ask the vision model to describe one image.
 *
 * @param {Object} params
 * @param {string} params.prompt The rendered prompt.
 * @param {string|{data: string, mimeType: string}} params.image Base64 image.
 * @param {string} params.operation Usage-log operation label.
 * @param {string} [params.effort] The course's reasoning effort for parsing.
 * @returns {Promise<{ description: string|null, usage: Object }>} A null
 *   description means the model judged the image decorative.
 */
async function describeImage({ prompt, image, operation, effort = null }) {
  const { content, usage } = await generateStructured({
    prompt,
    schema: IMAGE_DESCRIPTION_SCHEMA,
    images: [image],
    model: getVisionModel(),
    effort,
    schemaName: "image_description",
    operation,
  });

  const description = parseDescription(content);
  if (description.toLowerCase().includes("decorative") && description.length < 150) {
    return { description: null, usage };
  }
  return { description, usage };
}

module.exports = { renderPromptTemplate, describeImage };
