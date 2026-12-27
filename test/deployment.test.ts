import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp, parseArguments } from '../src/index.ts'
import { projectDeployment } from '../src/deployment.ts'
import type { Deployment } from '../src/deployment.ts'
import type { Language } from '../src/template.ts'
import { dependencyVersion } from '../src/dependencies.ts'

const deployments: Deployment[] = ['none', 'github-pages', 'neocities', 'wix', 'cloudflare', 'vercel', 'netlify']
const languages: Language[] = ['ts', 'js']

test('parses deployment and feature flags, rejecting missing and invalid values', () => {
  for (const deploy of deployments) {
    const options = parseArguments(['site', '--deploy', deploy, '--typescript', 'none', '--framework', 'preact', '--css', 'tailwind', '--yes'])
    assert.equal(options.deploy, deploy)
    assert.equal(options.typescript, 'none')
    assert.equal(Object.hasOwn(options, 'language'), false)
    assert.equal(options.framework, 'preact')
    assert.equal(options.css, 'tailwind')
    assert.equal(options.yes, true)
    assert.equal(options.targetDirectory, 'site')
  }
  for (const flag of ['--deploy', '--typescript', '--framework']) {
    assert.throws(() => parseArguments([flag]), /must be/)
    assert.throws(() => parseArguments([flag, 'invalid']), /must be/)
    assert.throws(() => parseArguments([flag, '--yes']), /must be/)
  }
  assert.equal(parseArguments(['--yes']).css, undefined)
  assert.throws(() => parseArguments(['--no-tailwind']), /Unknown option/)
})

for (const language of languages) {
  for (const deploy of deployments) {
    test(`generates ${language}/${deploy} project deployment files and instructions`, async (t) => {
      const parent = mkdtempSync(join(tmpdir(), 'domstack-deploy-'))
      t.after(() => rmSync(parent, { recursive: true, force: true }))
      const directory = join(parent, 'site')
      await createApp({ targetDirectory: directory, typescript: language === 'js' ? 'none' : 'vanilla', deploy, install: false, framework: 'preact', css: 'tailwind' })
      const result = projectDeployment(deploy, language, 'site')
      for (const [path, content] of Object.entries(result.files)) {
        assert.equal(readFileSync(join(directory, path), 'utf8'), content)
      }
      const readme = readFileSync(join(directory, 'README.md'), 'utf8')
      const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
      assert.equal(manifest.devDependencies['@wix/cli'], deploy === 'wix' ? dependencyVersion('@wix/cli') : undefined)
      assert.equal(manifest.devDependencies['async-neocities'], deploy === 'neocities' ? dependencyVersion('async-neocities') : undefined)
      assert.equal(manifest.devDependencies.wrangler, deploy === 'cloudflare' ? dependencyVersion('wrangler') : undefined)
      assert.equal(manifest.devDependencies.vercel, deploy === 'vercel' ? dependencyVersion('vercel') : undefined)
      assert.equal(manifest.devDependencies['netlify-cli'], deploy === 'netlify' ? dependencyVersion('netlify-cli') : undefined)
      assert.equal(existsSync(join(directory, 'AGENTS.md')), deploy === 'wix')
      const skillDirectory = join(directory, '.agents/skills/domstack-wix-headless')
      assert.equal(existsSync(skillDirectory), deploy === 'wix')
      if (deploy === 'wix') {
        for (const path of ['SKILL.md', 'agents/openai.yaml', 'references/form-integration.md', 'references/migration.md']) {
          assert.equal(readFileSync(join(skillDirectory, path), 'utf8'), readFileSync(new URL(`../skills/domstack-wix-headless/${path}`, import.meta.url), 'utf8'))
        }
        assert.ok(readme.includes('.agents/skills/domstack-wix-headless/SKILL.md'))
        assert.ok(readFileSync(join(directory, 'AGENTS.md'), 'utf8').includes('.agents/skills/domstack-wix-headless/SKILL.md'))
      }
      assert.ok(readme.includes(`eject --language ${language} --framework preact --css tailwind --yes`))
      assert.doesNotMatch(readme, /restore/)
      assert.match(readFileSync(join(directory, 'src/interactive/page.html'), 'utf8'), /href="\.\.\/"/)
      if (deploy === 'none') {
        assert.deepEqual(result, { files: {}, readme: '' })
        assert.ok(!readdirSync(directory).includes('.github'))
        assert.doesNotMatch(readme, /## .* deployment/)
      } else {
        assert.ok(readme.endsWith(result.readme))
        const workflow = result.files[`.github/workflows/${deploy}.yml`] ?? ''
        assert.ok(workflow.includes('uses: actions/checkout@v4\n        with:\n          persist-credentials: false'))
        assert.match(workflow, /branches: \[main\]/)
        assert.match(workflow, /workflow_dispatch:/)
        assert.match(workflow, /run: npm install/)
        if (!['cloudflare', 'vercel', 'netlify'].includes(deploy)) assert.match(workflow, /run: npm run build/)
        assert.match(workflow, /cancel-in-progress: false/)
        if (deploy === 'github-pages') {
          assert.equal(manifest.scripts.deploy, 'gh workflow run github-pages.yml')
          assert.match(workflow, /pages: write/)
          assert.match(workflow, /id-token: write/)
          assert.match(workflow, /DOMSTACK_BASE_PATH: \$\{\{ steps.pages.outputs.base_path }}/)
          assert.match(workflow, /path: public/)
          assert.match(readme, /does not automatically rewrite/)
          const source = result.files[`src/globals/global.vars.${language}`] ?? ''
          const previous = process.env['DOMSTACK_BASE_PATH']
          t.after(() => {
            if (previous === undefined) delete process.env['DOMSTACK_BASE_PATH']
            else process.env['DOMSTACK_BASE_PATH'] = previous
          })
          for (const [input, expected] of [[undefined, ''], ['', ''], ['/', ''], ['/repo/', '/repo'], ['/repo', '/repo']]) {
            if (input === undefined) delete process.env['DOMSTACK_BASE_PATH']
            else process.env['DOMSTACK_BASE_PATH'] = input
            const { default: vars } = await import(`data:text/javascript,${encodeURIComponent(source)}#${String(input)}`)
            assert.equal(vars.basePath, expected)
          }
        } else if (deploy === 'netlify') {
          const config = readFileSync(join(directory, 'netlify.toml'), 'utf8')
          assert.match(config, /^\[build\]$/m)
          assert.match(config, /command = "npm run build"/)
          assert.match(config, /publish = "public"/)
          assert.doesNotMatch(config, /redirects|functions/)
          assert.equal(manifest.scripts.deploy, 'netlify deploy --prod --context production')
          assert.equal(manifest.engines.node, '>=22.13.0')
          for (const secret of ['NETLIFY_AUTH_TOKEN', 'NETLIFY_SITE_ID']) {
            assert.ok(workflow.includes(`${secret}: \${{ secrets.${secret} }}`))
          }
          assert.match(workflow, /run: npm run deploy/)
          assert.doesNotMatch(workflow, /run: npm run build/)
          assert.match(readFileSync(join(directory, '.gitignore'), 'utf8'), /^\.netlify\/$/m)
          assert.match(readme, /builds during/)
        } else if (deploy === 'vercel') {
          const config = JSON.parse(readFileSync(join(directory, 'vercel.json'), 'utf8'))
          assert.equal(config.framework, null)
          assert.equal(config.buildCommand, 'npm run build')
          assert.equal(config.outputDirectory, 'public')
          assert.equal(manifest.scripts.deploy, 'vercel deploy --prod')
          for (const secret of ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID']) {
            assert.ok(workflow.includes(`${secret}: \${{ secrets.${secret} }}`))
          }
          assert.ok(workflow.indexOf('pull --yes --environment=production') < workflow.indexOf('build --prod'))
          assert.ok(workflow.indexOf('build --prod') < workflow.indexOf('npm run deploy -- --prebuilt'))
          assert.doesNotMatch(workflow, /run: npm run build/)
          assert.match(readFileSync(join(directory, '.gitignore'), 'utf8'), /^\.vercel\/$/m)
          assert.match(readme, /build remotely/)
        } else if (deploy === 'cloudflare') {
          const config = JSON.parse(readFileSync(join(directory, 'wrangler.jsonc'), 'utf8'))
          assert.equal(config.name, 'site')
          assert.equal(config.workers_dev, true)
          assert.deepEqual(config.build, { command: 'npm run build' })
          assert.deepEqual(config.assets, { directory: './public', not_found_handling: '404-page' })
          assert.equal(config.main, undefined)
          assert.equal(manifest.scripts.deploy, 'wrangler deploy')
          assert.equal(manifest.scripts['cloudflare:login'], 'wrangler login')
          assert.match(workflow, /run: npm run deploy/)
          assert.doesNotMatch(workflow, /run: npm run build/)
          assert.match(workflow, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets.CLOUDFLARE_API_TOKEN }}/)
          assert.match(workflow, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ secrets.CLOUDFLARE_ACCOUNT_ID }}/)
          const ignore = readFileSync(join(directory, '.gitignore'), 'utf8')
          assert.match(ignore, /^\.wrangler\/$/m)
          assert.match(ignore, /^\.dev\.vars\*$/m)
          assert.match(readme, /--dry-run/)
        } else if (deploy === 'wix') {
          assert.equal(manifest.engines.node, '>=24.22.1')
          assert.equal(manifest.scripts.deploy, 'npm run build && wix release')
          assert.equal(manifest.scripts['wix:login'], 'wix login')
          assert.equal(manifest.scripts.wix, 'wix')
          assert.match(workflow, /WIX_API_KEY: \$\{\{ secrets.WIX_API_KEY }}/)
          assert.match(workflow, /login --api-key "\$WIX_API_KEY"/)
          assert.ok(workflow.indexOf('npm run build') < workflow.indexOf('npm run wix -- release'))
          assert.doesNotMatch(workflow, /env pull|finalize-migration|@wix\/new/)
          assert.equal(existsSync(join(directory, 'wix.config.json')), false)
          assert.match(readFileSync(join(directory, '.gitignore'), 'utf8'), /^\.env\*$/m)
          assert.match(readFileSync(join(directory, '.gitignore'), 'utf8'), /^\.wix\/$/m)
          assert.match(readme, /"outputDirectory": "\.\/public"/)
          assert.match(readme, /current migration download/)
        } else {
          assert.equal(manifest.scripts.deploy, 'npm run build && async-neocities --src public')
          assert.match(workflow, /uses: bcomnes\/deploy-to-neocities@v3/)
          assert.match(workflow, /api_key: \$\{\{ secrets.NEOCITIES_API_TOKEN }}/)
          assert.match(workflow, /dist_dir: public/)
          assert.match(workflow, /cleanup: false/)
          assert.match(workflow, /neocities_supporter: false/)
          assert.doesNotMatch(workflow, /uses: .*async-neocities/)
          assert.match(readme, /not the action name/)
        }
      }
    })
  }
}

test('Cloudflare uses a valid Worker name derived from the target directory', async (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'domstack-cloudflare-name-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  for (const [name, expected] of [['My.Site_Name', 'my-site-name'], ['a'.repeat(70), 'a'.repeat(63)]]) {
    const directory = join(parent, name!)
    await createApp({ targetDirectory: directory, deploy: 'cloudflare', install: false })
    assert.equal(JSON.parse(readFileSync(join(directory, 'wrangler.jsonc'), 'utf8')).name, expected)
  }
})
