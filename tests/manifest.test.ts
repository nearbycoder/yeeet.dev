import assert from 'node:assert/strict'
import test from 'node:test'
import {
  channelHostnameLabel,
  diffManifests,
  generateRandomSlug,
  normalizeChannelName,
  normalizeFilePath,
  normalizeSlug,
  validateManifest,
  versionUrl,
} from '../src/server/deployments'
import {
  normalizeCustomDomain,
  verifyCustomDomainDns,
} from '../src/server/custom-domains'
import { normalizeAnalyticsPath } from '../src/server/analytics'
import {
  generateShareNonce,
  hashDeploymentPassword,
  shareTokenForDeployment,
  verifyDeploymentPassword,
  verifyDeploymentShareToken,
} from '../src/server/deployment-access'
import { hashInvitationCode } from '../src/server/invitations'
import { maybeServeDocs } from '../src/server/docs-site'
import { getYeeetlingDesign } from '../src/components/yeeetling'
import {
  displayNameFromSlug,
  renderSiteSocialImage,
  siteSocialImageSvg,
} from '../src/server/site-social-image'
import {
  GENERATED_SOCIAL_IMAGE_PATH,
  injectSiteSocialMetadata,
} from '../src/server/site-social-metadata'
import {
  publicSiteOrigin,
  shouldUseSpaFallback,
  siteResponsePolicy,
} from '../src/server/site-gateway'
import {
  isPrivateWebhookAddress,
  normalizeWebhookUrl,
  webhookSignature,
} from '../src/server/webhooks'
import {
  applySiteHeaders,
  isPrivateSiteRulePath,
  matchingRedirect,
  parseHeaderRules,
  parseRedirectRules,
} from '../src/server/site-rules'
import { candidatePaths } from '../src/lib/route-resolution'
import { safeRedirectPath } from '../src/lib/format'
import { decodeCursor, encodeCursor } from '../src/server/pagination'

async function withEnvironment<T>(
  values: Record<string, string | undefined>,
  run: () => T | Promise<T>,
) {
  const originals = Object.fromEntries(
    Object.keys(values).map((key) => [key, process.env[key]]),
  )
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    return await run()
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('normalizes valid site slugs', () => {
  assert.equal(normalizeSlug('  Comet-Docs '), 'comet-docs')
  assert.equal(normalizeSlug('a'), 'a')
})

test('rejects unsafe or invalid site slugs', () => {
  for (const slug of ['-bad', 'bad-', 'bad--name', 'UP PER', '']) {
    assert.throws(() => normalizeSlug(slug))
  }
})

test('normalizes platform-independent file paths', () => {
  assert.equal(normalizeFilePath('/assets\\app.js'), 'assets/app.js')
  assert.equal(normalizeFilePath('./index.html'), 'index.html')
})

test('rejects traversal and empty file paths', () => {
  assert.throws(() => normalizeFilePath('../secret'))
  assert.throws(() => normalizeFilePath('/'))
})

test('validates and normalizes content-addressed manifests', () => {
  const checksum = 'A'.repeat(64)
  const manifest = validateManifest([
    { path: 'index.html', size: 12, checksum },
  ])
  assert.equal(manifest.files[0].checksum, checksum.toLowerCase())
  assert.throws(
    () =>
      validateManifest([
        { path: 'index.html', size: 12, checksum: 'not-a-sha256' },
      ]),
    /Invalid SHA-256 checksum/,
  )
})

test('calculates deterministic deployment diffs and byte totals', () => {
  const hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)
  const diff = diffManifests(
    [
      {
        path: 'added.js',
        size: 5,
        contentType: 'text/javascript',
        checksum: hashA,
      },
      {
        path: 'changed.css',
        size: 7,
        contentType: 'text/css',
        checksum: hashB,
      },
      {
        path: 'same.html',
        size: 11,
        contentType: 'text/html',
        checksum: hashA,
      },
    ],
    [
      {
        path: 'changed.css',
        size: 6,
        contentType: 'text/css',
        checksum: hashA,
      },
      {
        path: 'removed.png',
        size: 13,
        contentType: 'image/png',
        checksum: hashB,
      },
      {
        path: 'same.html',
        size: 11,
        contentType: 'text/html',
        checksum: hashA,
      },
    ],
  )
  assert.deepEqual(diff.added, ['added.js'])
  assert.deepEqual(diff.changed, ['changed.css'])
  assert.deepEqual(diff.removed, ['removed.png'])
  assert.deepEqual(diff.unchanged, ['same.html'])
  assert.deepEqual(diff.summary, {
    added: 1,
    changed: 1,
    removed: 1,
    unchanged: 1,
    uploadBytes: 12,
    unchangedBytes: 11,
    removedBytes: 13,
  })
})

test('normalizes analytics paths without retaining high-cardinality identifiers', () => {
  assert.equal(normalizeAnalyticsPath('/products/12345', 200), '/products/:id')
  assert.equal(
    normalizeAnalyticsPath('/invite/person@example.com', 200),
    '/invite/:id',
  )
  assert.equal(
    normalizeAnalyticsPath('/build/52eabb5f36c842468422893db39607d3', 200),
    '/build/:id',
  )
  assert.equal(
    normalizeAnalyticsPath('/one/two/three/four/five', 200),
    '/one/two/three/four/*',
  )
  assert.equal(normalizeAnalyticsPath('/private/account-name', 404), '/(error)')
})

test('builds immutable version URLs from the configured site domain', async () => {
  await withEnvironment({ SITE_DOMAIN: 'sites.example.com' }, () => {
    assert.equal(
      versionUrl('52eabb5f-36c8-4246-8422-893db39607d3'),
      'https://v-52eabb5f36c842468422893db39607d3.sites.example.com',
    )
  })
})

test('hashes normalized invitation codes without storing plaintext', () => {
  assert.equal(
    hashInvitationCode('  invite_example  '),
    '56c2c6bb21faeed949f91c9b0edb77c3537205bbbe5d755ba5bd7897cff481e9',
  )
  assert.equal(
    hashInvitationCode('invite_example'),
    hashInvitationCode('  invite_example  '),
  )
})

test('generates valid readable random site names', () => {
  const first = generateRandomSlug()
  assert.match(first, /^[a-z]+-[a-z]+-[a-f0-9]{6}$/)
})

test('builds unambiguous wildcard-safe channel labels', () => {
  assert.equal(normalizeChannelName('  Staging '), 'staging')
  assert.equal(
    channelHostnameLabel('cosmic-docs', 'staging'),
    'cosmic-docs--staging',
  )
  const long = channelHostnameLabel('a'.repeat(63), 'feature-preview')
  assert.equal(long.length, 63)
  assert.match(long, /--feature-preview$/)
  assert.throws(() => normalizeChannelName('production'), /cannot be live/)
  assert.throws(() => normalizeChannelName('bad--channel'), /single hyphens/)
})

test('generates stable Yeeetlings with thousands of distinct designs', () => {
  assert.deepEqual(getYeeetlingDesign('comet'), getYeeetlingDesign('comet'))
  assert.notDeepEqual(
    getYeeetlingDesign('comet'),
    getYeeetlingDesign('satellite'),
  )

  const designs = new Set(
    Array.from({ length: 5000 }, (_, index) =>
      JSON.stringify(getYeeetlingDesign(`site-${index}`)),
    ),
  )
  assert.ok(designs.size > 4000)
})

test('generates a deterministic 1200 by 630 social card with the original Yeeetling', () => {
  assert.equal(displayNameFromSlug('cosmic-pickle'), 'Cosmic Pickle')
  const svg = siteSocialImageSvg({
    hostname: 'cosmic-pickle.site.yeeet.dev',
    slug: 'cosmic-pickle',
  })
  assert.match(svg, /width="1200" height="630"/)
  assert.match(svg, /Cosmic Pickle/)
  assert.match(svg, /cosmic-pickle\.site\.yeeet\.dev/)
  assert.match(svg, /yeeetling-social-card/)

  const first = renderSiteSocialImage({
    hostname: 'cosmic-pickle.site.yeeet.dev',
    slug: 'cosmic-pickle',
  })
  const second = renderSiteSocialImage({
    hostname: 'cosmic-pickle.site.yeeet.dev',
    slug: 'cosmic-pickle',
  })
  assert.deepEqual(first, second)
  assert.deepEqual([...first.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  assert.ok(first.byteLength > 75_000)
  assert.equal(first.readUInt32BE(16), 1200)
  assert.equal(first.readUInt32BE(20), 630)
})

test('injects an automatic social card only when the site has not supplied one', () => {
  const html =
    '<!doctype html><html><head><title>Cosmic Docs</title></head><body>Hi</body></html>'
  const generated = injectSiteSocialMetadata(html, {
    hostname: 'cosmic-pickle.site.yeeet.dev',
    imageUrl: `https://cosmic-pickle.site.yeeet.dev${GENERATED_SOCIAL_IMAGE_PATH}`,
    pageUrl: 'https://cosmic-pickle.site.yeeet.dev/',
    siteName: 'Cosmic Pickle',
  })
  assert.match(generated, /property="og:image"/)
  assert.match(generated, /name="twitter:image"/)
  assert.match(generated, /content="1200"/)
  assert.match(generated, /content="630"/)
  assert.match(generated, /content="Cosmic Docs"/)
  assert.match(generated, /_yeeet\/og\.png/)

  const partial =
    '<html><head><meta property="og:title" content="Handmade title"></head></html>'
  const supplemented = injectSiteSocialMetadata(partial, {
    hostname: 'custom.example.com',
    imageUrl: 'https://custom.example.com/_yeeet/og.png',
    pageUrl: 'https://custom.example.com/',
    siteName: 'Custom',
  })
  assert.equal(supplemented.match(/property="og:title"/g)?.length, 1)
  assert.match(supplemented, /content="Handmade title"/)
  assert.match(supplemented, /property="og:image"/)

  const custom =
    '<html><head><META content="/mine.png" PROPERTY="OG:IMAGE"></head></html>'
  assert.equal(
    injectSiteSocialMetadata(custom, {
      hostname: 'custom.example.com',
      imageUrl: 'https://custom.example.com/_yeeet/og.png',
      pageUrl: 'https://custom.example.com/',
      siteName: 'Custom',
    }),
    custom,
  )
})

test('uses the public HTTPS origin for generated metadata in production', async () => {
  await withEnvironment({ NODE_ENV: 'production' }, () => {
    assert.equal(
      publicSiteOrigin(new Request('http://test.site.yeeet.dev/about')),
      'https://test.site.yeeet.dev',
    )
  })
  assert.equal(
    publicSiteOrigin(
      new Request('http://test.site.yeeet.dev/about', {
        headers: { 'x-forwarded-proto': 'https' },
      }),
    ),
    'https://test.site.yeeet.dev',
  )
})

test('normalizes custom hostnames and rejects URLs or reserved hosts', () => {
  assert.equal(normalizeCustomDomain('Docs.Example.com.'), 'docs.example.com')
  assert.throws(() => normalizeCustomDomain('https://docs.example.com'))
  assert.throws(() => normalizeCustomDomain('demo.site.yeeet.dev'))
})

test('uses SPA fallback for navigations but not missing assets or static mode', () => {
  assert.equal(
    shouldUseSpaFallback(
      new Request('https://demo.site.yeeet.dev/settings/profile', {
        headers: { accept: 'text/html,application/xhtml+xml' },
      }),
      true,
    ),
    true,
  )
  assert.equal(
    shouldUseSpaFallback(
      new Request('https://demo.site.yeeet.dev/assets/missing.js', {
        headers: { accept: 'text/html' },
      }),
      true,
    ),
    false,
  )
  assert.equal(
    shouldUseSpaFallback(
      new Request('https://demo.site.yeeet.dev/settings'),
      false,
    ),
    false,
  )
})

test('parses and applies deployment _headers rules in declaration order', () => {
  const rules = parseHeaderRules(`# Cache assets for a week
/assets/*
  Cache-Control: public, max-age=604800
  X-Frame-Options: DENY

/*
  X-Robots-Tag: noindex
`)
  const headers = new Headers({ 'cache-control': 'public, max-age=0' })
  applySiteHeaders(headers, rules, '/assets/app.js')
  assert.equal(headers.get('cache-control'), 'public, max-age=604800')
  assert.equal(headers.get('x-frame-options'), 'DENY')
  assert.equal(headers.get('x-robots-tag'), 'noindex')

  assert.throws(
    () => parseHeaderRules('/\n  Set-Cookie: admin=true'),
    /controlled by Yeeet/,
  )
  assert.throws(
    () => parseHeaderRules('/\n  Content-Type: text/plain'),
    /controlled by Yeeet/,
  )
})

test('matches redirects, named parameters, and internal rewrites', () => {
  const rules = parseRedirectRules(`# Old documentation
/docs/:page /guides/:page 308
/app/* /index.html 200
/out https://example.com/new 302
`)
  assert.deepEqual(matchingRedirect(rules, '/docs/start'), {
    from: '/docs/:page',
    to: '/guides/start',
    status: 308,
  })
  assert.deepEqual(matchingRedirect(rules, '/app/settings/profile'), {
    from: '/app/*',
    to: '/index.html',
    status: 200,
  })
  assert.equal(matchingRedirect(rules, '/missing'), null)
  assert.throws(
    () => parseRedirectRules('/proxy https://example.com 200'),
    /external proxy rewrites/,
  )
  assert.throws(
    () => parseRedirectRules('/proxy //example.com 200'),
    /external proxy rewrites/,
  )
})

test('keeps immutable versions out of crawler indexes and archives', () => {
  const policy = siteResponsePolicy('text/html', true, false)
  assert.equal(policy.cacheControl, 'public, max-age=31536000, immutable')
  assert.equal(
    policy.xRobotsTag,
    'noindex, nofollow, noarchive, nosnippet, noimageindex',
  )
})

test('keeps mutable deployment channels out of crawler indexes', () => {
  const policy = siteResponsePolicy('text/html', false, false, true)
  assert.equal(
    policy.cacheControl,
    'public, max-age=0, s-maxage=10, stale-while-revalidate=30',
  )
  assert.match(policy.xRobotsTag ?? '', /noindex/)
})

test('prevents private deployments from being stored or crawled', () => {
  const policy = siteResponsePolicy('text/javascript', true, true)
  assert.equal(policy.cacheControl, 'private, no-store, max-age=0')
  assert.match(policy.xRobotsTag ?? '', /noindex/)
  assert.match(policy.xRobotsTag ?? '', /noarchive/)
})

test('hashes deployment passwords and validates signed share tokens', async () => {
  const passwordHash = await hashDeploymentPassword('correct-horse-battery')
  assert.equal(
    await verifyDeploymentPassword('correct-horse-battery', passwordHash),
    true,
  )
  assert.equal(
    await verifyDeploymentPassword('wrong-password', passwordHash),
    false,
  )

  const original = process.env.BETTER_AUTH_SECRET
  process.env.BETTER_AUTH_SECRET = 'test-only-private-share-secret'
  const deploymentId = '52eabb5f-36c8-4246-8422-893db39607d3'
  const nonce = generateShareNonce()
  const token = shareTokenForDeployment(deploymentId, nonce)
  assert.equal(verifyDeploymentShareToken(token, deploymentId, nonce), true)
  assert.equal(
    verifyDeploymentShareToken(`${token}x`, deploymentId, nonce),
    false,
  )
  if (original === undefined) delete process.env.BETTER_AUTH_SECRET
  else process.env.BETTER_AUTH_SECRET = original
})

test('signs webhook payloads and rejects private callback networks', async () => {
  const body = '{"event":"deployment.ready"}'
  const signature = webhookSignature('whsec_example', 1_700_000_000, body)
  assert.match(signature, /^t=1700000000,v1=[a-f0-9]{64}$/)
  assert.equal(
    signature,
    webhookSignature('whsec_example', 1_700_000_000, body),
  )
  assert.notEqual(
    signature,
    webhookSignature('whsec_example', 1_700_000_001, body),
  )
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    'fd00::1',
  ]) {
    assert.equal(isPrivateWebhookAddress(address), true)
  }
  assert.equal(isPrivateWebhookAddress('8.8.8.8'), false)
  await assert.rejects(
    normalizeWebhookUrl('https://127.0.0.1/hook'),
    /private or loopback/,
  )
  await withEnvironment({ NODE_ENV: 'development' }, async () => {
    assert.equal(
      await normalizeWebhookUrl('http://localhost:4000/hook'),
      'http://localhost:4000/hook',
    )
  })
})

test('serves configured human and machine-readable docs', async () => {
  await withEnvironment(
    {
      BETTER_AUTH_URL: 'https://deploy.example.com',
      DOCS_HOST: 'docs.example.com',
      SITE_DOMAIN: 'sites.example.com',
    },
    async () => {
      const home = maybeServeDocs(new Request('https://docs.example.com/'))
      assert.ok(home)
      assert.equal(home.status, 200)
      assert.match(home.headers.get('content-type') ?? '', /^text\/html/)
      const html = await home.text()
      assert.match(html, /From folder to <span>HTTPS<\/span>/)
      assert.match(html, /Static Sites with Optional Bun Backends/)
      assert.match(html, /Open source and self-hostable/)
      assert.match(html, /https:\/\/deploy\.example\.com\/dashboard/)
      assert.match(html, /sites\.example\.com/)

      const llms = maybeServeDocs(
        new Request('https://docs.example.com/llms.txt'),
      )
      assert.ok(llms)
      assert.match(llms.headers.get('content-type') ?? '', /^text\/plain/)
      const agentDocs = await llms.text()
      assert.match(agentDocs, /yeeet deploy \.\/dist --json/)
      assert.match(agentDocs, /Backends: _server.ts \+ SQLite/)
      assert.match(agentDocs, /yeeet check <dir> --json/)
      const full = maybeServeDocs(
        new Request('https://docs.example.com/llms-full.txt'),
      )
      assert.ok(full)
      const fullText = await full.text()
      assert.match(fullText, /bun:sqlite/)
      assert.match(fullText, /testContext/)
      assert.match(fullText, /Migrations and the migration strategy/)

      const openapi = maybeServeDocs(
        new Request('https://docs.example.com/openapi.json'),
      )
      assert.ok(openapi)
      assert.equal(openapi.status, 307)
      assert.equal(
        openapi.headers.get('location'),
        'https://deploy.example.com/openapi.json',
      )

      assert.equal(maybeServeDocs(new Request('https://docs.yeeet.dev/')), null)

      const controlPlaneLlms = maybeServeDocs(
        new Request('https://deploy.example.com/llms.txt'),
      )
      assert.ok(controlPlaneLlms)
      assert.equal(controlPlaneLlms.status, 307)
      assert.equal(
        controlPlaneLlms.headers.get('location'),
        'https://docs.example.com/llms.txt',
      )
    },
  )
})

test('only docs.yeeet.dev counts visits', async () => {
  const counter = 'https://app.bloodhog.com'
  for (const [host, counted] of [
    ['docs.yeeet.dev', true],
    ['docs.example.com', false],
  ] as const) {
    await withEnvironment({ DOCS_HOST: host }, async () => {
      for (const path of ['/', '/unknown']) {
        const page = maybeServeDocs(new Request(`https://${host}${path}`))
        assert.ok(page)
        const policy = page.headers.get('content-security-policy') ?? ''
        assert.equal(policy.includes(`script-src ${counter} '`), counted)
        assert.equal(policy.includes(`connect-src ${counter};`), counted)
        assert.equal((await page.text()).includes(counter), counted)
      }
    })
  }
})

test('docs host handles HEAD, unsupported methods, and unknown paths', async () => {
  await withEnvironment({ DOCS_HOST: 'docs.example.com' }, async () => {
    const head = maybeServeDocs(
      new Request('https://docs.example.com/llms-full.txt', { method: 'HEAD' }),
    )
    assert.ok(head)
    assert.equal(await head.text(), '')

    const post = maybeServeDocs(
      new Request('https://docs.example.com/', { method: 'POST' }),
    )
    assert.ok(post)
    assert.equal(post.status, 405)
    assert.equal(post.headers.get('allow'), 'GET, HEAD')

    const missing = maybeServeDocs(
      new Request('https://docs.example.com/unknown'),
    )
    assert.ok(missing)
    assert.equal(missing.status, 404)

    assert.equal(maybeServeDocs(new Request('https://yeeet.dev/')), null)
  })
})

test('blocks encoded or normalized paths targeting private rule or backend files', () => {
  for (const [path, expected] of [
    ['/%5fheaders', '_headers'],
    ['//_headers', '_headers'],
    ['/./_redirects', '_redirects'],
  ] as const) {
    const resolved = candidatePaths(path)
    assert.ok(resolved.includes(expected), path)
    const filtered = resolved.filter(
      (candidate) => !isPrivateSiteRulePath(candidate),
    )
    assert.equal(filtered.includes(expected), false, path)
  }
  assert.deepEqual(candidatePaths('/../secret'), [])
  assert.deepEqual(candidatePaths('/foo%00bar'), [])
})

test('hardens _headers and _redirects against control chars, reserved headers, and protocol-relative splats', () => {
  assert.throws(
    () => parseHeaderRules('/\n  X-Yeeet-Request-Id: forged'),
    /controlled by Yeeet/,
  )
  assert.throws(
    () => parseHeaderRules('/\n  X-Test: hello\u2603'),
    /needs a safe value/,
  )
  const rules = parseRedirectRules('/go/* /:splat 302')
  assert.deepEqual(matchingRedirect(rules, '/go//evil.com'), {
    from: '/go/*',
    to: '/evil.com',
    status: 302,
  })
  assert.deepEqual(matchingRedirect(rules, '/go/docs'), {
    from: '/go/*',
    to: '/docs',
    status: 302,
  })
})

test('injectSiteSocialMetadata preserves replacement tokens like $& and $$ literally', () => {
  const html =
    '<!doctype html><html><head><title>Price $&amp; $$100</title></head><body>Hi</body></html>'
  const out = injectSiteSocialMetadata(html, {
    hostname: 'demo.site.yeeet.dev',
    imageUrl: 'https://demo.site.yeeet.dev/_yeeet/og.png',
    pageUrl: 'https://demo.site.yeeet.dev/$&/$$',
    siteName: 'Demo $& $$',
  })
  assert.equal(out.match(/<\/head>/g)?.length, 1)
  assert.match(out, /content="https:\/\/demo\.site\.yeeet\.dev\/\$&amp;\/\$\$"/)
})

test('rejects impossible calendar timestamps in pagination cursors', () => {
  const valid = encodeCursor(
    { cursorTime: '2026-02-28T12:34:56.000000', id: 'row-1' },
    { kind: 'test' },
  )
  assert.equal(decodeCursor(valid, { kind: 'test' })?.id, 'row-1')
  const impossible = encodeCursor(
    { cursorTime: '2026-02-31T00:00:00.000000', id: 'row-1' },
    { kind: 'test' },
  )
  assert.throws(() => decodeCursor(impossible, { kind: 'test' }), {
    code: 'invalid_cursor',
  })
})

test('safeRedirectPath allows only same-origin relative paths', () => {
  assert.equal(
    safeRedirectPath('/dashboard?site=comet#top'),
    '/dashboard?site=comet#top',
  )
  for (const bad of [
    '//evil.com/phish',
    '/\\evil.com',
    'https://evil.com',
    'javascript:alert(1)',
    '/ok\nInjected: 1',
  ]) {
    assert.equal(safeRedirectPath(bad), '/dashboard', bad)
  }
})

test('normalizeCustomDomain rejects docs host and control-plane subdomains', async () => {
  await withEnvironment(
    {
      BETTER_AUTH_URL: 'https://yeeet.dev',
      DOCS_HOST: 'docs.yeeet.dev',
      SITE_DOMAIN: 'site.yeeet.dev',
    },
    () => {
      assert.throws(() => normalizeCustomDomain('docs.yeeet.dev'))
      assert.throws(() => normalizeCustomDomain('api.yeeet.dev'))
      assert.throws(() => normalizeCustomDomain('sub.docs.yeeet.dev'))
    },
  )
})

test('customer domain verification requires its exact TXT token and exclusive edge routing', () => {
  const token = 'yeeet-verify=claim'
  const ip = '192.0.2.5'
  const verified = { txt: [['yeeet-verify=', 'claim']], ipv4: [ip], ipv6: [] }
  assert.deepEqual(verifyCustomDomainDns(verified, token, ip), {
    ownsDomain: true,
    routesToYeeet: true,
  })
  for (const answers of [
    { ...verified, ipv4: [] },
    { ...verified, ipv4: [ip, '192.0.2.99'] },
    { ...verified, ipv6: ['2001:db8::1'] },
  ]) {
    assert.equal(verifyCustomDomainDns(answers, token, ip).routesToYeeet, false)
  }
  assert.equal(
    verifyCustomDomainDns({ ...verified, txt: [[`${token}-other`]] }, token, ip)
      .ownsDomain,
    false,
  )
})
