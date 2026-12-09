import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';

describe('App dashboard shell', () => {
  it('renders ModelRelay branding, overview heading, and explicit placeholder sections', () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('ModelRelay');
    expect(html).toContain('Overview');
    expect(html).toContain('Service Health');
    expect(html).toContain('Provider Status');
    expect(html).toContain('PLACEHOLDER');
  });
});
