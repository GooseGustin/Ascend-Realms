const fs = require('fs');

const content = fs.readFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/explorer/FileExplorer.tsx', 'utf8');

const oldText = `{open &&\n        node.children.map((child) => (\n          <Branch\n            key={child.path}\n            node={child}\n            depth={depth + 1}\n            selected={selected}\n            onSelect={onSelect}\n            onNewNote={onNewNote}\n            onNewFolder={onNewFolder}\n            onRelocate={onRelocate}\n          />\n        ))}\n    </div>\n  );\n}`;

const newText = `{creatingNoteIn === node.path && (\n        <CreatingInput\n          folder={node.path}\n          mode="note"\n          onSubmit={handleNoteCreated}\n          onCancel={handleCreateCancelled}\n        />\n      )}\n      {creatingFolderIn === node.path && (\n        <CreatingInput\n          folder={node.path}\n          mode="folder"\n          onSubmit={handleFolderCreated}\n          onCancel={handleCreateCancelled}\n        />\n      )}\n\n      {open &&\n        node.children.map((child) => (\n          <Branch\n            key={child.path}\n            node={child}\n            depth={depth + 1}\n            selected={selected}\n            onSelect={onSelect}\n            onNewNote={onNewNote}\n            onNewFolder={onNewFolder}\n            onRelocate={onRelocate}\n          />\n        ))}\n    </div>\n  );\n}`;

if (content.includes(oldText)) {
  const newContent = content.replace(oldText, newText);
  fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/explorer/FileExplorer.tsx', newContent);
  console.log('Fixed!');
} else {
  console.log('Pattern not found');
}