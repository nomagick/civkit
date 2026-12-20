import { CivComponent, Template } from '@civkit/fe';

/**
 * Demonstrates that Civ-FE AOT works for dynamically and asynchronously built templates
 * and CSS — because `civ-fe-aot` loads the live component class in the JS engine instead
 * of statically scanning source files.
 */
async function loadBannerConfig() {
    await Promise.resolve();
    return {
        label: 'CSP Mode',
        accent: '#0b6e4f',
    };
}

const config = await loadBannerConfig();

const dynamicMarkup = `
    <div class="banner" :data-mode="mode">
        <strong>${config.label}:</strong> {{ mode }}
    </div>
`;

const dynamicCss = `
    :host .banner {
        font-family: system-ui, sans-serif;
        padding: 8px 12px;
        border-left: 4px solid ${config.accent};
    }
`;

@Template(dynamicMarkup, dynamicCss)
export class StatusBanner extends CivComponent {
    mode = 'strict (no unsafe-eval)';
}
