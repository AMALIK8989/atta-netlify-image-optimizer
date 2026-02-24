const fs = require('fs-extra');
const path = require('path');
const sharp = require('sharp');
const { optimize } = require('svgo');
const cheerio = require('cheerio'); // For parsing HTML

const CACHE_FILE = '.image-cache.json';

module.exports = {
  name: 'netlify-image-optimizer',

  inputs: {
    resizeWidth: 1200,
    quality: 80,
    convertToWebP: true
  },

  async onPostBuild({ constants, inputs, utils }) {
    const publishDir = constants.PUBLISH_DIR;

    // Load cache
    const cachePath = path.join(publishDir, CACHE_FILE);
    let cache = {};
    if (fs.existsSync(cachePath)) {
      cache = await fs.readJSON(cachePath);
    }

    // 1️⃣ Collect all <img> src paths from HTML
    const htmlFiles = await fs.readdir(publishDir);
    let imgPaths = [];

    for (let file of htmlFiles) {
      const ext = path.extname(file).toLowerCase();
      if (ext !== '.html') continue;

      const filePath = path.join(publishDir, file);
      const htmlContent = await fs.readFile(filePath, 'utf-8');
      const $ = cheerio.load(htmlContent);

      $('img').each((i, el) => {
        let src = $(el).attr('src');
        if (src && !src.startsWith('http')) { // only local images
          const absPath = path.join(publishDir, src);
          imgPaths.push(absPath);
        }
      });
    }

    // Remove duplicates
    imgPaths = [...new Set(imgPaths)];

    // 2️⃣ Optimize images in parallel
    await Promise.all(imgPaths.map(async (filePath) => {
      if (!fs.existsSync(filePath)) return;

      const ext = path.extname(filePath).toLowerCase();
      const stats = await fs.stat(filePath);
      const mtime = stats.mtimeMs;

      // Skip if cached and unchanged
      if (cache[filePath] && cache[filePath] === mtime) return;

      try {
        if (['.jpg', '.jpeg', '.png', '.webp', '.tiff', '.avif'].includes(ext)) {
          let pipeline = sharp(filePath).resize({ width: inputs.resizeWidth });

          switch (ext) {
            case '.jpg':
            case '.jpeg':
              pipeline = pipeline.jpeg({ quality: inputs.quality });
              break;
            case '.png':
              pipeline = pipeline.png({ compressionLevel: 9 });
              break;
            case '.webp':
              pipeline = pipeline.webp({ quality: inputs.quality });
              break;
            case '.tiff':
              pipeline = pipeline.tiff({ quality: 80 });
              break;
            case '.avif':
              pipeline = pipeline.avif({ quality: 50 });
              break;
          }

          await pipeline.toFile(filePath);
          utils.status.show({ summary: `Optimized: ${filePath}` });

          // Convert to WebP if option enabled and not already WebP
          if (inputs.convertToWebP && !['.webp', '.avif'].includes(ext)) {
            const webpPath = filePath.replace(ext, '.webp');
            await sharp(filePath)
              .webp({ quality: inputs.quality })
              .toFile(webpPath);
            utils.status.show({ summary: `Converted to WebP: ${filePath}` });
          }

        } else if (ext === '.svg') {
          const svgContent = await fs.readFile(filePath, 'utf-8');
          const result = optimize(svgContent, { path: filePath });
          await fs.writeFile(filePath, result.data, 'utf-8');
          utils.status.show({ summary: `Optimized SVG: ${filePath}` });
        } else {
          utils.status.show({ summary: `Skipped unsupported file: ${filePath}` });
        }

        // Update cache
        cache[filePath] = mtime;

      } catch (err) {
        utils.build.failBuild(`Error processing ${filePath}: ${err}`);
      }
    }));

    // 3️⃣ Save cache
    await fs.writeJSON(cachePath, cache);
  }
};