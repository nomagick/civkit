import * as fswalk from '@nodelib/fs.walk';

export async function walkDirForSummary(dirPath: string) {
    const walkStream = fswalk.walkStream(dirPath, {
        followSymbolicLinks: false,
        stats: true,
        throwErrorOnBrokenSymbolicLink: false
    });

    let sizeAcc = 0;
    let fileCountAcc = 0;

    walkStream.on('data', (entry: fswalk.Entry) => {
        if (entry.stats?.isFile() || entry.stats?.isSymbolicLink()) {
            sizeAcc += entry.stats.size;
            fileCountAcc += 1;
        }
    });

    return new Promise<{ totalSize: number; fileCount: number; }>((resolve, reject) => {
        walkStream.on('end', () => {
            resolve({
                totalSize: sizeAcc,
                fileCount: fileCountAcc
            });
        });
        walkStream.on('error', (err) => reject(err));
    });
}
