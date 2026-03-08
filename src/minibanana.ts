#!/usr/bin/env node

import { OpenRouter } from "@openrouter/sdk";
import type { ChatGenerationParams } from "@openrouter/sdk/models";
import { Command, InvalidArgumentError } from "commander";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const IMAGE_MIME_TYPES = new Map<string, string>([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".webp", "image/webp"],
]);

const OUTPUT_FORMATS = new Set<string>([
  ".avif",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".tif",
  ".tiff",
  ".webp",
]);

type InputImageMessage = {
  type: "image_url";
  imageUrl: {
    url: string;
  };
};

type CliOptions = {
  prompt: string;
  model: string;
  out: string;
  in: string[];
  apiKey?: string;
  quality: number;
  aspectRatio?: string;
};

type NonStreamingChatGenerationParams = ChatGenerationParams & {
  stream?: false;
};

function collect(value: string, previous: string[]): string[] {
  return previous.concat(value);
}

function parseQuality(value: string): number {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new InvalidArgumentError("--quality must be an integer from 1 to 100.");
  }

  return parsed;
}

function parseAspectRatio(value: string): string {
  const match = value.match(/^(\d+):(\d+)$/);

  if (!match) {
    throw new InvalidArgumentError(
      "--aspect-ratio must look like WIDTH:HEIGHT, for example 16:9.",
    );
  }

  const widthText = match[1];
  const heightText = match[2];

  if (!widthText || !heightText) {
    throw new InvalidArgumentError(
      "--aspect-ratio must look like WIDTH:HEIGHT, for example 16:9.",
    );
  }

  const width = Number.parseInt(widthText, 10);
  const height = Number.parseInt(heightText, 10);

  if (width <= 0 || height <= 0) {
    throw new InvalidArgumentError(
      "--aspect-ratio values must both be greater than 0.",
    );
  }

  return `${width}:${height}`;
}

function resolveImageMimeType(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  const mimeType = IMAGE_MIME_TYPES.get(extension);

  if (!mimeType) {
    throw new InvalidArgumentError(
      `Unsupported image type for --in: ${filePath}`,
    );
  }

  return mimeType;
}

async function loadPrompt(promptValue: string): Promise<string> {
  if (!promptValue.startsWith("@")) {
    return promptValue;
  }

  const promptPath = promptValue.slice(1);

  if (!promptPath) {
    throw new Error("Expected a file path after '@' in --prompt.");
  }

  return readFile(promptPath, "utf8");
}

async function inputFileToDataUrl(filePath: string): Promise<string> {
  const mimeType = resolveImageMimeType(filePath);
  const fileBuffer = await readFile(filePath);
  const base64 = fileBuffer.toString("base64");

  return `data:${mimeType};base64,${base64}`;
}

function decodeDataUrl(dataUrl: string): Buffer {
  const match = dataUrl.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,([\s\S]+)$/);

  if (!match) {
    throw new Error("Received an invalid data URL from OpenRouter.");
  }

  const [, , isBase64, payload] = match;

  if (!payload) {
    throw new Error("Received an invalid data URL from OpenRouter.");
  }

  if (isBase64) {
    return Buffer.from(payload, "base64");
  }

  return Buffer.from(decodeURIComponent(payload), "utf8");
}

async function imageUrlToBuffer(imageUrl: string): Promise<Buffer> {
  if (imageUrl.startsWith("data:")) {
    return decodeDataUrl(imageUrl);
  }

  const response = await fetch(imageUrl);

  if (!response.ok) {
    throw new Error(
      `Failed to download generated image: ${response.status} ${response.statusText}`,
    );
  }

  return Buffer.from(await response.arrayBuffer());
}

async function convertImageForOutput(
  imageBuffer: Buffer,
  outputPath: string,
  quality: number,
): Promise<Buffer> {
  const extension = path.extname(outputPath).toLowerCase();

  if (!OUTPUT_FORMATS.has(extension)) {
    throw new InvalidArgumentError(
      `Unsupported output format for --out: ${outputPath}. Use .jpg, .jpeg, .png, .webp, .avif, .gif, .tif, or .tiff.`,
    );
  }

  const image = sharp(imageBuffer, { animated: true });

  switch (extension) {
    case ".jpg":
    case ".jpeg":
      return image.jpeg({ quality }).toBuffer();
    case ".png":
      return image.png().toBuffer();
    case ".webp":
      return image.webp().toBuffer();
    case ".avif":
      return image.avif().toBuffer();
    case ".gif":
      return image.gif().toBuffer();
    case ".tif":
    case ".tiff":
      return image.tiff().toBuffer();
    default:
      throw new InvalidArgumentError(
        `Unsupported output format for --out: ${outputPath}.`,
      );
  }
}

async function buildInputImages(filePaths: string[]): Promise<InputImageMessage[]> {
  return Promise.all(
    filePaths.map(async (filePath) => ({
      type: "image_url",
      imageUrl: {
        url: await inputFileToDataUrl(filePath),
      },
    })),
  );
}

function createChatGenerationParams(
  options: CliOptions,
  prompt: string,
  inputImages: InputImageMessage[],
): NonStreamingChatGenerationParams {
  const chatGenerationParams: NonStreamingChatGenerationParams = {
    model: options.model,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: prompt,
          },
          ...inputImages,
        ],
      },
    ],
    modalities: ["image"],
    stream: false,
  };

  if (options.aspectRatio) {
    chatGenerationParams.imageConfig = {
      aspect_ratio: options.aspectRatio,
    };
  }

  return chatGenerationParams;
}

function getOutputPathForImage(outputPath: string, index: number): string {
  if (index === 0) {
    return outputPath;
  }

  const parsedPath = path.parse(outputPath);

  return path.join(
    parsedPath.dir,
    `${parsedPath.name}${index + 1}${parsedPath.ext}`,
  );
}

async function run(options: CliOptions): Promise<void> {
  const apiKey = options.apiKey || process.env.OPENROUTER_API_KEY;

  if (!apiKey) {
    throw new Error(
      "Missing API key. Set OPENROUTER_API_KEY or pass --api-key.",
    );
  }

  const prompt = await loadPrompt(options.prompt);
  const inputImages = await buildInputImages(options.in);

  const openrouter = new OpenRouter({ apiKey });
  const result = await openrouter.chat.send({
    chatGenerationParams: createChatGenerationParams(options, prompt, inputImages),
  });

  const generatedImages = result.choices[0]?.message?.images ?? [];

  if (generatedImages.length === 0) {
    throw new Error("OpenRouter did not return any images.");
  }

  await mkdir(path.dirname(options.out), { recursive: true });

  const outputPaths = await Promise.all(
    generatedImages.map(async (image, index) => {
      const imageUrl = image.imageUrl?.url;

      if (!imageUrl) {
        throw new Error("OpenRouter returned an image without a usable URL.");
      }

      const outputPath = getOutputPathForImage(options.out, index);
      const imageBuffer = await imageUrlToBuffer(imageUrl);
      const convertedImageBuffer = await convertImageForOutput(
        imageBuffer,
        outputPath,
        options.quality,
      );

      await writeFile(outputPath, convertedImageBuffer);

      return outputPath;
    }),
  );

  outputPaths.forEach((outputPath) => {
    console.log(outputPath);
  });
}

const program = new Command();

program
  .name("minibanana")
  .description("Generate an image with OpenRouter.")
  .requiredOption("--prompt <prompt>", "Prompt text, or @path/to/prompt.md")
  .requiredOption("--model <model>", "OpenRouter model name")
  .requiredOption("--out <file>", "Where to write the generated image")
  .option(
    "--in <image>",
    "Optional input image to include in the model context. Repeat for multiple images.",
    collect,
    [],
  )
  .option(
    "--api-key <key>",
    "OpenRouter API key. Defaults to OPENROUTER_API_KEY.",
  )
  .option(
    "--quality <number>",
    "JPEG output quality from 1 to 100. Only used for .jpg/.jpeg output.",
    parseQuality,
    70,
  )
  .option(
    "--aspect-ratio <ratio>",
    "Aspect ratio to pass through to the model, for example 16:9.",
    parseAspectRatio,
  )
  .showHelpAfterError()
  .addHelpText(
    "after",
    `
Examples:
  $ minibanana --prompt "A friendly whale" --model "bytedance-seed/seedream-4.5" --out myimage.png
  $ minibanana --prompt @prompt.md --model "bytedance-seed/seedream-4.5" --out myimage.jpg --quality 80
  $ minibanana --prompt @prompt.md --model "bytedance-seed/seedream-4.5" --aspect-ratio 16:9 --out myimage.jpg
  $ minibanana --prompt @prompt.md --in image1.jpg --in image2.jpg --model "bytedance-seed/seedream-4.5" --out myimage.jpg
`,
  )
  .action(async (rawOptions) => {
    await run(rawOptions as CliOptions);
  });

try {
  await program.parseAsync(process.argv);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
