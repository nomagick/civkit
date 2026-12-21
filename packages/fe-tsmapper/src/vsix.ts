import { crc32 } from 'node:zlib';

export interface ZipEntry {
    /** Path inside the archive, `/`-separated. */
    name: string;
    data: Buffer;
}

/** MS-DOS date for 1980-01-01, the earliest a zip can hold: fixed, so archives are reproducible. */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_NAMES = 0x0800;

/**
 * A zip archive with its entries stored uncompressed: all a VSIX needs, without a dependency.
 */
export function storedZip(entries: readonly ZipEntry[]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name, 'utf8');
        const crc = crc32(entry.data);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(UTF8_NAMES, 6);
        local.writeUInt16LE(0, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(DOS_DATE, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(entry.data.length, 18);
        local.writeUInt32LE(entry.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        locals.push(local, name, entry.data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(UTF8_NAMES, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(DOS_DATE, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(entry.data.length, 20);
        central.writeUInt32LE(entry.data.length, 24);
        central.writeUInt16LE(name.length, 28);
        // Extra field, comment, disk number, internal and external attributes: none.
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += local.length + name.length + entry.data.length;
    }

    const centralDirectory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDirectory.length, 12);
    end.writeUInt32LE(offset, 16);

    return Buffer.concat([...locals, centralDirectory, end]);
}

export interface VsixManifest {
    publisher: string;
    name: string;
    version: string;
    displayName: string;
    description: string;
    engine: string;
    /** The extension's icon: a PNG, its path inside the extension. */
    icon?: string;
}

function escapeXml(text: string): string {
    return text.split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');
}

/**
 * A VS Code extension package: the extension's files under `extension/`, plus the two
 * manifests the VSIX format requires.
 */
export function vsix(manifest: VsixManifest, files: readonly ZipEntry[]): Buffer {
    const contentTypes = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension=".json" ContentType="application/json"/>',
        '<Default Extension=".vsixmanifest" ContentType="text/xml"/>',
        '<Default Extension=".md" ContentType="text/markdown"/>',
        '<Default Extension=".js" ContentType="application/javascript"/>',
        '<Default Extension=".png" ContentType="image/png"/>',
        '<Default Extension=".svg" ContentType="image/svg+xml"/>',
        '</Types>',
    ].join('');
    const vsixManifest = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">',
        '<Metadata>',
        `<Identity Language="en-US" Id="${escapeXml(manifest.name)}" Version="${escapeXml(manifest.version)}" Publisher="${escapeXml(manifest.publisher)}"/>`,
        `<DisplayName>${escapeXml(manifest.displayName)}</DisplayName>`,
        `<Description xml:space="preserve">${escapeXml(manifest.description)}</Description>`,
        '<Categories>Programming Languages</Categories>',
        '<Properties>',
        `<Property Id="Microsoft.VisualStudio.Code.Engine" Value="${escapeXml(manifest.engine)}"/>`,
        '</Properties>',
        ...manifest.icon ? [`<Icon>extension/${escapeXml(manifest.icon)}</Icon>`] : [],
        '</Metadata>',
        '<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>',
        '<Dependencies/>',
        '<Assets>',
        '<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>',
        ...manifest.icon ? [`<Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${escapeXml(manifest.icon)}" Addressable="true"/>`] : [],
        '</Assets>',
        '</PackageManifest>',
    ].join('');

    return storedZip([
        { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
        { name: 'extension.vsixmanifest', data: Buffer.from(vsixManifest, 'utf8') },
        ...files.map((file) => ({ name: `extension/${file.name}`, data: file.data })),
    ]);
}
