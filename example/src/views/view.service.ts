import { Injectable, NotFoundException } from '@nestjs/common';
import Handlebars from 'handlebars';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** `example/templates`, from `src/views` under Vitest and `dist/views` once built. */
const TEMPLATES = join(__dirname, '..', '..', 'templates');

/** The templates there are, by the name `render` takes. */
const KNOWN = new Set(['order-receipt.html', 'order-receipt.xml']);

/**
 * Renders a Handlebars template from `example/templates`.
 *
 * The view watcher wraps `render`, so each call is recorded with the template's
 * name, the format read from it, the time it took and the size of the output —
 * or the error, for a template there is none of.
 */
@Injectable()
export class ViewService {
  private readonly compiled = new Map<string, Handlebars.TemplateDelegate>();

  async render(
    template: string,
    locals: Record<string, unknown>,
  ): Promise<string> {
    return (await this.compile(template))(locals);
  }

  private async compile(
    template: string,
  ): Promise<Handlebars.TemplateDelegate> {
    const cached = this.compiled.get(template);
    if (cached) return cached;

    if (!KNOWN.has(template)) {
      throw new NotFoundException(`There is no template ${template}`);
    }

    const source = await readFile(join(TEMPLATES, `${template}.hbs`), 'utf8');
    const compiled = Handlebars.compile(source, { strict: true });
    this.compiled.set(template, compiled);
    return compiled;
  }
}
