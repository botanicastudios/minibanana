# minibanana

Tiny CLI for generating images with OpenRouter.

## Install

```bash
npm install -g minibanana
```

Or run it with npx:

```bash
npx minibanana --prompt "A friendly whale" --model "google/gemini-nano-banana-3" --out myimage.png
```

## Usage

```bash
minibanana --prompt "A friendly whale" --model "google/gemini-nano-banana-3" --out myimage.png
minibanana --prompt @prompt.md --model "google/gemini-nano-banana-3" --out myimage.jpg --quality 80
minibanana --prompt @prompt.md --model "google/gemini-nano-banana-3" --aspect-ratio 16:9 --resolution 2K --out myimage.jpg
minibanana --prompt @prompt.md --in image1.jpg --in image2.jpg --model "google/gemini-nano-banana-3" --out myimage.jpg
```

## Options

- `--prompt <prompt>`: Required. Prompt text, or `@path/to/file.md`.
- `--model <model>`: Required. OpenRouter model name.
- `--out <file>`: Required. Output path for generated images. If the API returns multiple images, extra files are written as `name2.ext`, `name3.ext`, and so on.
- `--in <image>`: Optional. Repeat to attach one or more input images.
- `--api-key <key>`: Optional. Falls back to `OPENROUTER_API_KEY`.
- `--quality <number>`: Optional. JPEG quality from 1 to 100. Defaults to `70`.
- `--aspect-ratio <ratio>`: Optional. Passed through to OpenRouter as `aspect_ratio`, for example `16:9`.
- `--resolution <size>`: Optional. Passed through to OpenRouter as `resolution`, for example `1K`, `2K`, or `4K`. The values a model accepts are listed on its OpenRouter page.
- `--api <mode>`: Optional. `images` (default) calls OpenRouter's Images API. `chat` calls the older chat completions route, which does not support `--resolution`.

## Notes

- Requests go to OpenRouter's Images API (`POST /api/v1/images`) unless you pass `--api chat`.
- Input images are sent to OpenRouter as data URLs, in `input_references`.
- The CLI writes returned images to `--out`, then appends `2`, `3`, and so on before the extension if multiple images are returned.
- The CLI converts the returned image to match the `--out` extension.
- Supported output formats are `.jpg`, `.jpeg`, `.png`, `.webp`, `.avif`, `.gif`, `.tif`, and `.tiff`.
- Aspect ratio and resolution validation is intentionally minimal: it only checks the syntax, such as `16:9` and `2K`. OpenRouter rejects values the model does not support.
