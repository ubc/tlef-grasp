const mammoth = require("mammoth");
const cheerio = require("cheerio");
const { DOCX_IMAGE_DESCRIPTION_PROMPT } = require("../constants/app-constants");
const { renderPromptTemplate, describeImage } = require("./image-description");

// Effort and the prompt are resolved on the main thread and passed in: this
// runs inside a parse worker, which has no database connection to read course
// settings.
async function describeEmbeddedImage(image, contextText, promptTemplate, effort) {
  try {
    const result = await describeImage({
      prompt: renderPromptTemplate(promptTemplate, DOCX_IMAGE_DESCRIPTION_PROMPT, { contextText }),
      image,
      operation: "docx-image",
      effort,
    });
    if (!result.description) console.log(`⚠️ Image ignored (classified as decorative)`);
    return result;
  } catch (error) {
    console.error("Error describing image:", error);
    return { description: null, usage: { totalTokens: 0 } };
  }
}

async function parseDocx(buffer, promptTemplate = DOCX_IMAGE_DESCRIPTION_PROMPT, effort = null) {
  let totalTokens = 0;
  
  // Extract HTML with images embedded as base64
  const result = await mammoth.convertToHtml(
    { buffer: buffer },
    {
      convertImage: mammoth.images.imgElement((image) => {
        return image.read("base64").then((imageBuffer) => {
          return {
            src: "data:" + image.contentType + ";base64," + imageBuffer
          };
        });
      })
    }
  );

  const html = result.value;
  const $ = cheerio.load(html);
  
  // We want to process each image sequentially
  const imgElements = $('img').toArray();
  for (let i = 0; i < imgElements.length; i++) {
    const img = $(imgElements[i]);
    const src = img.attr('src');
    const dataUri = src && src.match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
    if (dataUri) {
      const image = { mimeType: dataUri[1], data: dataUri[2] };
      
      // Get some surrounding text for context
      // We'll get text from the parent or preceding siblings
      const contextText = img.parent().text().substring(0, 300) || img.parent().prev().text().substring(0, 300) || "No context available";
      
      console.log(`📸 Getting description for DOCX image ${i+1}/${imgElements.length}...`);
      const result = await describeEmbeddedImage(image, contextText, promptTemplate, effort);
      
      if (result && result.usage) {
        totalTokens += result.usage.totalTokens || result.usage.total_tokens || 0;
      }
      
      if (result && result.description) {
        console.log(`✅ Image described successfully: "${result.description}"`);
        // Replace image tag with a descriptive text block
        img.replaceWith(`\n\n[Image Description: ${result.description}]\n\n`);
      } else {
        img.remove();
      }
    }
  }

  // After replacing images, get the clean text
  // Replace block elements with newlines to preserve structure
  $('p, h1, h2, h3, h4, h5, h6, li, br, div').append('\n');
  let cleanText = $.text();
  
  // Clean up excessive whitespace
  cleanText = cleanText
    .replace(/\n\s*\n/g, "\n\n")
    .replace(/^\s+|\s+$/gm, "")
    .trim();

  return { content: cleanText, tokenUsage: totalTokens };
}

module.exports = { parseDocx };
