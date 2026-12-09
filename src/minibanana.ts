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

const IMAGES_API_URL = "https://openrouter.ai/api/v1/images";

const API_MODES = ["images", "chat"] as const;

type ApiMode = (typeof API_MODES)[number];

type CliOptions = {
  prompt: string;
  model: string;
  out: string;
  in: string[];
  apiKey?: string;
  quality: number;
  aspectRatio?: string;
  resolution?: string;
  api: ApiMode;
};

type ImagesApiRequest = {
  model: string;
  prompt: string;
  response_format: "b64_json";
  aspect_ratio?: string;
  resolution?: string;
  input_references?: Array<{
    type: "image_url";
    image_url: {
      url: string;
    };
  }>;
};

type ImagesApiResponse = {
  data?: Array<{
    url?: string;
    b64_json?: string;
  }>;
  error?: {
    message?: string;
  };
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

function parseResolution(value: string): string {
  const normalized = value.trim().toUpperCase();

  if (!/^\d+(\.\d+)?K?$/.test(normalized)) {
    throw new InvalidArgumentError(
      "--resolution must look like 1K, 2K, or 4K.",
    );
  }

  return normalized;
}

function parseApiMode(value: string): ApiMode {
  const normalized = value.trim().toLowerCase();
  const apiMode = API_MODES.find((mode) => mode === normalized);

  if (!apiMode) {
    throw new InvalidArgumentError("--api must be images or chat.");
  }

  return apiMode;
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

function createImagesApiRequest(
  options: CliOptions,
  prompt: string,
  inputImages: InputImageMessage[],
): ImagesApiRequest {
  const request: ImagesApiRequest = {
    model: options.model,
    prompt,
    response_format: "b64_json",
  };

  if (options.aspectRatio) {
    request.aspect_ratio = options.aspectRatio;
  }

  if (options.resolution) {
    request.resolution = options.resolution;
  }

  if (inputImages.length > 0) {
    request.input_references = inputImages.map((inputImage) => ({
      type: "image_url",
      image_url: {
        url: inputImage.imageUrl.url,
      },
    }));
  }

  return request;
}

async function readImagesApiResponse(response: Response): Promise<ImagesApiResponse> {
  const responseText = await response.text();

  try {
    return JSON.parse(responseText) as ImagesApiResponse;
  } catch {
    return {
      error: {
        message: responseText.trim().slice(0, 500),
      },
    };
  }
}

async function generateWithImagesApi(
  options: CliOptions,
  prompt: string,
  inputImages: InputImageMessage[],
  apiKey: string,
): Promise<Buffer[]> {
  const response = await fetch(IMAGES_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(createImagesApiRequest(options, prompt, inputImages)),
  });

  const result = await readImagesApiResponse(response);

  if (!response.ok) {
    const detail = result.error?.message || response.statusText;

    throw new Error(`OpenRouter request failed (${response.status}): ${detail}`);
  }

  return Promise.all(
    (result.data ?? []).map(async (image) => {
      if (image.b64_json) {
        return Buffer.from(image.b64_json, "base64");
      }

      if (image.url) {
        return imageUrlToBuffer(image.url);
      }

      throw new Error("OpenRouter returned an image without any image data.");
    }),
  );
}

async function generateWithChatApi(
  options: CliOptions,
  prompt: string,
  inputImages: InputImageMessage[],
  apiKey: string,
): Promise<Buffer[]> {
  const openrouter = new OpenRouter({ apiKey });
  const result = await openrouter.chat.send({
    chatGenerationParams: createChatGenerationParams(options, prompt, inputImages),
  });

  const generatedImages = result.choices[0]?.message?.images ?? [];

  return Promise.all(
    generatedImages.map(async (image) => {
      const imageUrl = image.imageUrl?.url;

      if (!imageUrl) {
        throw new Error("OpenRouter returned an image without a usable URL.");
      }

      return imageUrlToBuffer(imageUrl);
    }),
  );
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

  if (options.api === "chat" && options.resolution) {
    throw new Error(
      "--resolution is only supported with the images API. Remove --api chat to use it.",
    );
  }

  const prompt = await loadPrompt(options.prompt);
  const inputImages = await buildInputImages(options.in);

  const imageBuffers =
    options.api === "chat"
      ? await generateWithChatApi(options, prompt, inputImages, apiKey)
      : await generateWithImagesApi(options, prompt, inputImages, apiKey);

  if (imageBuffers.length === 0) {
    throw new Error("OpenRouter did not return any images.");
  }

  await mkdir(path.dirname(options.out), { recursive: true });

  const outputPaths = await Promise.all(
    imageBuffers.map(async (imageBuffer, index) => {
      const outputPath = getOutputPathForImage(options.out, index);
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
  .option(
    "--resolution <size>",
    "Output resolution to pass through to the model, for example 1K, 2K, or 4K.",
    parseResolution,
  )
  .option(
    "--api <mode>",
    "OpenRouter API to call: images (default) or chat for the older chat completions route.",
    parseApiMode,
    "images",
  )
  .showHelpAfterError()
  .addHelpText(
    "after",
    `
Examples:
  $ minibanana --prompt "A friendly whale" --model "google/gemini-nano-banana-3" --out myimage.png
  $ minibanana --prompt @prompt.md --model "google/gemini-nano-banana-3" --out myimage.jpg --quality 80
  $ minibanana --prompt @prompt.md --model "google/gemini-nano-banana-3" --aspect-ratio 16:9 --resolution 2K --out myimage.jpg
  $ minibanana --prompt @prompt.md --in image1.jpg --in image2.jpg --model "google/gemini-nano-banana-3" --out myimage.jpg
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
