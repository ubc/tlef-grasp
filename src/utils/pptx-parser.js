const fs = require("fs").promises;
const os = require("os");
const path = require("path");
const { DocumentParsingModule } = require("ubc-genai-toolkit-document-parsing");
const { POWERPOINT_IMAGE_DESCRIPTION_PROMPT } = require("../constants/app-constants");
const { renderPromptTemplate, describeImage } = require("./image-description");

function describeSlideImage(image, promptTemplate, effort) {
  return describeImage({
    prompt: renderPromptTemplate(promptTemplate, POWERPOINT_IMAGE_DESCRIPTION_PROMPT, {
      slideNumber: image.slideNumber,
      fileName: image.fileName || "",
    }),
    image: { data: image.data.toString("base64"), mimeType: image.mimeType },
    operation: "pptx-slide-image",
    effort,
  });
}

async function parsePptx(buffer, fileName = "presentation.pptx", promptTemplate = POWERPOINT_IMAGE_DESCRIPTION_PROMPT, effort = null) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "grasp-pptx-"));
  const safeName = path.basename(fileName).replace(/[^\w.-]/g, "_") || "presentation.pptx";
  const tempPath = path.join(
    tempDir,
    safeName.toLowerCase().endsWith(".pptx") ? safeName : `${safeName}.pptx`
  );
  let totalTokens = 0;

  try {
    await fs.writeFile(tempPath, buffer);
    const parser = new DocumentParsingModule({
      imageConcurrency: 2,
      imageDescriber: async (image) => {
        const result = await describeSlideImage(image, promptTemplate, effort);
        if (result?.usage) {
          totalTokens += result.usage.totalTokens || result.usage.total_tokens || 0;
        }
        return result?.description || null;
      },
    });

    const result = await parser.parse({ filePath: tempPath }, "text");
    return {
      content: result.content,
      tokenUsage: totalTokens,
      metadata: result.metadata,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

module.exports = { parsePptx };
