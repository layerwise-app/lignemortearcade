import { createFileRoute } from '@tanstack/react-router';
import { useEffect } from 'react';
import { site, siteUrl } from '~/lib/site';
import { seo } from '~/utils/seo';
import { t } from '~/game/i18n';
import antonCss from '@fontsource/anton/latin-400.css?url';
import barlowCondensedCss from '@fontsource/barlow-condensed/latin-600.css?url';
import plexMonoCss from '@fontsource/ibm-plex-mono/latin-500.css?url';
import gameCss from '~/game/styles/game.css?url';

const title = 'Ligne Morte Arcade · Saint-Martin';

export const Route = createFileRoute('/')({
  head: () => {
    const tags = seo({
      title,
      description: site.description,
      path: '/',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'VideoGame',
        name: site.name,
        url: siteUrl('/'),
        description: site.description,
        genre: 'Arcade shooter',
        gamePlatform: 'Web browser'
      }
    });
    return {
      ...tags,
      meta: [
        ...tags.meta,
        {
          name: 'viewport',
          content: 'width=device-width, initial-scale=1, viewport-fit=cover'
        },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-title', content: 'Ligne Morte' },
        {
          name: 'apple-mobile-web-app-status-bar-style',
          content: 'black-translucent'
        },
        { name: 'theme-color', content: '#090d0d' }
      ],
      links: [
        ...(tags.links ?? []),
        { rel: 'license', href: '/credits.txt' },
        { rel: 'apple-touch-icon', href: '/touch-icon.png' },
        { rel: 'icon', href: '/line.svg' },
        { rel: 'preload', href: '/title/platform.webp', as: 'image' },
        { rel: 'stylesheet', href: antonCss },
        { rel: 'stylesheet', href: barlowCondensedCss },
        { rel: 'stylesheet', href: plexMonoCss },
        { rel: 'stylesheet', href: gameCss }
      ]
    };
  },
  component: GamePage
});

// The game starts itself when its entry module loads, and must only do so
// once per page load, in the browser.
let started = false;

function GamePage() {
  useEffect(() => {
    if (started || import.meta.env.SSR) return;
    started = true;
    // Set here, not in the markup: the server renders in English and the language is only known in the browser.
    document.getElementById('view')?.setAttribute('aria-label', t('Saint-Martin station'));
    import('~/game/app/game-session-bootstrap').catch((error) => {
      const message = document.createElement('p');
      message.style.cssText =
        'font:16px/1.6 monospace;position:fixed;inset:30%;color:white;z-index:5';
      message.textContent = t('Cannot load the game.') + ' ' + error.message;
      document.body.appendChild(message);
      console.error(error);
    });
  }, []);

  return (
    <>
      <canvas id='view' aria-label='Saint-Martin station' />
      <img id='poster' src='/title/platform.webp' alt='' />
      <noscript>Enable JavaScript and WebGPU to enter Saint-Martin.</noscript>
    </>
  );
}
