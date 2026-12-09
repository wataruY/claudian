/** Vault file paths and links as the form handles them: vault-relative with '/', and http(s) URLs. */

/** Whether the value is an http(s) URL the form may link to; the URL must also parse. */
export function isWebUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/** Whether the value names a file in the vault: relative, with no empty, "." or ".." segment. */
export function isVaultPath(value: string): boolean {
  return value !== '' && !value.startsWith('/') && value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..');
}

/** Whether the value names a folder in the vault, with or without its trailing slash. */
export function isVaultFolder(value: string): boolean {
  const path = value.replace(/\/$/, '');
  return path !== '' && isVaultPath(path);
}

/** The prefix every file under the folder starts with; "records" and "records/" give the same prefix. */
export function vaultFolderPrefix(folder: string): string {
  return folder.endsWith('/') ? folder : `${folder}/`;
}

/** A vault path's note name as a badge shows it: the basename without ".md". */
export function noteBaseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

/** A vault path as the answered card writes it inside [[ ]]: the whole path without ".md", so notes that share a basename stay apart. */
export function notePathWithoutMd(path: string): string {
  return path.replace(/\.md$/i, '');
}
