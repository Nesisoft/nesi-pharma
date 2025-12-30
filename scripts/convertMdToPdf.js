#!/usr/bin/env node
/**
 * Script to convert Markdown documentation to styled HTML
 * The HTML can then be opened in a browser and printed to PDF
 */

import { marked } from 'marked';
import fs from 'fs';
import path from 'path';

const inputFile = process.argv[2] || './docs/PharmacyPMS_Database_Schema.md';
const outputFile = process.argv[3] || inputFile.replace('.md', '.html');

const markdown = fs.readFileSync(inputFile, 'utf-8');

// Configure marked for GFM (GitHub Flavored Markdown)
marked.setOptions({
  gfm: true,
  breaks: false,
});

const htmlContent = marked.parse(markdown);

const styledHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>PharmacyPMS Database Schema Documentation</title>
  <style>
    @media print {
      body {
        font-size: 10pt;
        margin: 0;
        padding: 20px;
      }
      h1 { page-break-before: avoid; }
      h2 { page-break-before: always; }
      h2:first-of-type { page-break-before: avoid; }
      table { page-break-inside: avoid; }
      pre { page-break-inside: avoid; }
    }

    * {
      box-sizing: border-box;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      line-height: 1.6;
      color: #333;
      max-width: 1000px;
      margin: 0 auto;
      padding: 40px 20px;
      background: #fff;
    }

    h1 {
      color: #1a365d;
      border-bottom: 3px solid #3182ce;
      padding-bottom: 10px;
      font-size: 2em;
      margin-bottom: 20px;
    }

    h2 {
      color: #2c5282;
      border-bottom: 2px solid #90cdf4;
      padding-bottom: 8px;
      margin-top: 40px;
      font-size: 1.5em;
    }

    h3 {
      color: #2b6cb0;
      margin-top: 30px;
      font-size: 1.2em;
    }

    h4 {
      color: #3182ce;
      margin-top: 20px;
      font-size: 1.1em;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin: 15px 0;
      font-size: 0.9em;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
    }

    thead tr {
      background-color: #3182ce;
      color: white;
      text-align: left;
    }

    th, td {
      padding: 10px 12px;
      border: 1px solid #e2e8f0;
    }

    tbody tr:nth-child(even) {
      background-color: #f7fafc;
    }

    tbody tr:hover {
      background-color: #ebf4ff;
    }

    code {
      background-color: #edf2f7;
      padding: 2px 6px;
      border-radius: 4px;
      font-family: 'SF Mono', Consolas, 'Liberation Mono', Menlo, monospace;
      font-size: 0.9em;
      color: #d63384;
    }

    pre {
      background-color: #1a202c;
      color: #e2e8f0;
      padding: 16px;
      border-radius: 8px;
      overflow-x: auto;
      font-size: 0.85em;
      line-height: 1.5;
    }

    pre code {
      background: none;
      padding: 0;
      color: inherit;
    }

    blockquote {
      border-left: 4px solid #3182ce;
      margin: 20px 0;
      padding: 10px 20px;
      background-color: #ebf8ff;
      color: #2c5282;
    }

    hr {
      border: none;
      border-top: 1px solid #e2e8f0;
      margin: 30px 0;
    }

    strong {
      color: #2d3748;
    }

    ul, ol {
      padding-left: 25px;
    }

    li {
      margin: 5px 0;
    }

    a {
      color: #3182ce;
      text-decoration: none;
    }

    a:hover {
      text-decoration: underline;
    }

    /* Table of Contents styling */
    ol > li > a {
      font-weight: 500;
    }

    /* Index markers in tables */
    td:nth-child(3) {
      text-align: center;
      font-size: 0.85em;
    }

    .toc {
      background: #f7fafc;
      padding: 20px;
      border-radius: 8px;
      margin-bottom: 30px;
    }

    /* Header info styling */
    p strong {
      color: #4a5568;
    }

    /* Relationship section styling */
    p:has(strong:first-child:contains("Relationships")) {
      background: #f0fff4;
      padding: 10px;
      border-radius: 4px;
    }
  </style>
</head>
<body>
${htmlContent}
<footer style="margin-top: 50px; padding-top: 20px; border-top: 1px solid #e2e8f0; text-align: center; color: #718096; font-size: 0.9em;">
  <p>Generated on ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</p>
  <p>PharmacyPMS - Pharmacy Management System</p>
</footer>
</body>
</html>`;

fs.writeFileSync(outputFile, styledHtml);
console.log('HTML file generated: ' + outputFile);
console.log('\nTo convert to PDF:');
console.log('1. Open the HTML file in a browser');
console.log('2. Press Ctrl+P (or Cmd+P on Mac)');
console.log('3. Select "Save as PDF" as the destination');
console.log('4. Click Save');
