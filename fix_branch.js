const fs = require('fs');

const content = fs.readFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/explorer/FileExplorer.tsx', 'utf8');

const old = `</>
        }
      />
      {open &&
        node.children.map((child) => (
          <Branch
            key={child.path}
            node={child}
            depth={depth + 1}
            selected={selected}
            onSelect={onSelect}
            onNewNote={onNewNote}
            onNewFolder={onNewFolder}
            onRelocate={onRelocate}
          />))}
    </div>
  );
}`;

const newText = `</>
        }
      />
      {creatingNoteIn === node.path && (
        <CreatingInput
          folder={node.path}
          mode="note"
          onSubmit={handleNoteCreated}
          onCancel={handleCreateCancelled}
        />
      )}
      {creatingFolderIn === node.path && (
        <CreatingInput
          folder={node.path}
          mode="folder"
          onSubmit={handleFolderCreated}
          onCancel={handleCreateCancelled}
        />
      )}

      {open &&
        node.children.map((child) => (
          <Branch
            key={child.path}
            node={child}
            depth={depth + 1}
            selected={selected}
            onSelect={onSelect}
            onNewNote={onNewNote}
            onNewFolder={onNewFolder}
            onRelocate={onRelocate}
          />))}
    </div>
  );
}`;

if (content.includes(old)) {
  const newContent = content.replace(old, newText);
  fs.writeFileSync('c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/app/src/explorer/FileExplorer.tsx', newContent);
  console.log('Fixed!');
} else {
  console.log('Pattern not found');
}