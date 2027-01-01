export interface TreeNode {
  name: string;
  type: 'folder' | 'file';
  path: string;
  children: Record<string, TreeNode>;
  sortedChildren: TreeNode[];
}

function finalizeTree(node: TreeNode): TreeNode {
  node.sortedChildren = Object.values(node.children)
    .map(finalizeTree)
    .sort((a, b) => {
      if (a.type === 'folder' && b.type === 'file') return -1;
      if (a.type === 'file' && b.type === 'folder') return 1;
      return a.name.localeCompare(b.name);
    });
  return node;
}

export function buildTree(items: { path: string; type: string }[]): TreeNode {
  const root: TreeNode = {
    name: 'root',
    type: 'folder',
    path: '',
    children: {},
    sortedChildren: [],
  };

  for (const item of items) {
    if (!item || typeof item.path !== 'string') continue;
    const parts = item.path.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    let currentPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const itemType: 'folder' | 'file' = item.type === 'folder' ? 'folder' : 'file';

      if (!current.children[part]) {
        current.children[part] = {
          name: part,
          type: isLast ? itemType : 'folder',
          path: currentPath,
          children: {},
          sortedChildren: [],
        };
      } else if (!isLast) {
        // Intermediate segment must be a folder even if an earlier entry marked it as a file
        current.children[part].type = 'folder';
      } else if (itemType === 'file' && Object.keys(current.children[part].children).length === 0) {
        current.children[part].type = 'file';
      }

      current = current.children[part];
    }
  }

  return finalizeTree(root);
}
