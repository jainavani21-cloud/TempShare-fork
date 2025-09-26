document.addEventListener('DOMContentLoaded', () => {
    // Use the socket.io client served by the server
    let socket;
    try {
        socket = io();
    } catch (e) {
        console.warn('Socket.IO client failed to initialize:', e);
        socket = null;
    }

    const fileInput = document.getElementById('file-input');
    const filesList = document.getElementById('files-list');
    const shareLink = document.getElementById('share-link');
    const generateQR = document.getElementById('generate-qr');
    const qrModal = document.getElementById('qr-modal');
    const qrCode = document.getElementById('qr-code');
    const closeModal = document.querySelector('.close');

    // Attach listeners to any server-rendered buttons (fallback + initial)
    attachListenersToExistingButtons();

    // Load initial files (safe: only add if not present)
    fetch('/files')
        .then(response => response.json())
        .then(files => {
            files.forEach(filename => {
                if (!document.querySelector(`[data-filename="${CSS.escape(filename)}"]`)) {
                    addFileToList(filename);
                }
            });
            // ensure event handlers are attached for any new elements
            attachListenersToExistingButtons();
        })
        .catch(err => {
            console.error('Failed to fetch initial files:', err);
        });

    // File upload handling
    fileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const formData = new FormData();
        formData.append('file', file);

        try {
            const response = await fetch('/upload', {
                method: 'POST',
                body: formData
            });

            const result = await response.json();
            if (!response.ok) {
                showFlashMessage(result.error || 'Error uploading file', 'error');
            } else {
                // add immediately so uploader sees the file; other clients will get socket update
                if (result.filename && !document.querySelector(`[data-filename="${CSS.escape(result.filename)}"]`)) {
                    addFileToList(result.filename);
                    attachListenersToExistingButtons();
                }
                showFlashMessage(result.message || 'File uploaded', 'success');
            }
        } catch (error) {
            console.error('Error:', error);
            showFlashMessage('Error uploading file', 'error');
        }

        // Clear the input
        fileInput.value = '';
    });

    // Share link handling
    shareLink && shareLink.addEventListener('click', async () => {
        const url = shareLink.dataset.url;
        try {
            if (navigator.share) {
                await navigator.share({
                    title: 'TempShare',
                    text: 'Join my temporary file sharing session',
                    url: url
                });
            } else {
                await navigator.clipboard.writeText(url);
                showFlashMessage('Link copied to clipboard!', 'success');
            }
        } catch (error) {
            console.error('Error:', error);
            showFlashMessage('Error sharing link', 'error');
        }
    });

    // QR code handling
    generateQR && generateQR.addEventListener('click', async () => {
        try {
            const response = await fetch('/get-qr');
            if (!response.ok) {
                throw new Error('Failed to get QR');
            }
            const blob = await response.blob();
            qrCode.src = URL.createObjectURL(blob);
            qrModal.style.display = 'block';
            qrModal.setAttribute('aria-hidden', 'false');
        } catch (error) {
            console.error('Error:', error);
            showFlashMessage('Error generating QR code', 'error');
        }
    });

    // Close modal
    if (closeModal) {
        closeModal.addEventListener('click', () => {
            qrModal.style.display = 'none';
            qrModal.setAttribute('aria-hidden', 'true');
            // revoke blob url to free memory
            if (qrCode && qrCode.src) {
                URL.revokeObjectURL(qrCode.src);
                qrCode.src = '';
            }
        });
    }

    window.addEventListener('click', (e) => {
        if (e.target === qrModal) {
            qrModal.style.display = 'none';
            qrModal.setAttribute('aria-hidden', 'true');
            if (qrCode && qrCode.src) {
                URL.revokeObjectURL(qrCode.src);
                qrCode.src = '';
            }
        }
    });

    // Socket.io event handlers
    if (socket) {
        socket.on('connect', () => {
            console.info('Connected to socket server');
        });

        socket.on('file_added', (data) => {
            if (!document.querySelector(`[data-filename="${CSS.escape(data.filename)}"]`)) {
                addFileToList(data.filename);
                attachListenersToExistingButtons();
            }
        });

        socket.on('file_removed', (data) => {
            const fileElement = document.querySelector(`[data-filename="${CSS.escape(data.filename)}"]`);
            if (fileElement) {
                fileElement.remove();
            }
        });

        socket.on('disconnect', () => {
            console.info('Socket disconnected');
        });
    }

    // Helper function to add a file to the UI
    function addFileToList(filename) {
        // Skip duplicates
        if (document.querySelector(`[data-filename="${CSS.escape(filename)}"]`)) return;

        const fileItem = document.createElement('div');
        fileItem.className = 'file-item';
        fileItem.setAttribute('data-filename', filename);

        const fileName = document.createElement('span');
        fileName.className = 'file-name';
        fileName.textContent = filename;

        const buttonContainer = document.createElement('div');
        buttonContainer.className = 'button-container';

        const downloadButton = document.createElement('button');
        downloadButton.className = 'download-file';
        downloadButton.setAttribute('data-filename', filename);
        downloadButton.setAttribute('aria-label', `Download ${filename}`);
        downloadButton.innerHTML = '<span class="material-icons">download</span>';
        downloadButton.addEventListener('click', () => downloadFile(filename));

        const removeButton = document.createElement('button');
        removeButton.className = 'remove-file';
        removeButton.setAttribute('data-filename', filename);
        removeButton.setAttribute('aria-label', `Remove ${filename}`);
        removeButton.innerHTML = '<span class="material-icons">delete</span>';
        removeButton.addEventListener('click', () => removeFile(filename));

        buttonContainer.appendChild(downloadButton);
        buttonContainer.appendChild(removeButton);

        fileItem.appendChild(fileName);
        fileItem.appendChild(buttonContainer);
        filesList.appendChild(fileItem);
    }

    // Attach listeners to existing (server-rendered) buttons
    function attachListenersToExistingButtons() {
        document.querySelectorAll('.download-file').forEach(btn => {
            if (!btn.dataset.listenerAttached) {
                const filename = btn.getAttribute('data-filename');
                btn.addEventListener('click', () => downloadFile(filename));
                btn.dataset.listenerAttached = '1';
            }
        });
        document.querySelectorAll('.remove-file').forEach(btn => {
            if (!btn.dataset.listenerAttached) {
                const filename = btn.getAttribute('data-filename');
                btn.addEventListener('click', () => removeFile(filename));
                btn.dataset.listenerAttached = '1';
            }
        });
    }

    // Download file (open in new tab so current page isn't navigated away)
    function downloadFile(filename) {
        const encoded = encodeURIComponent(filename);
        window.open(`/download/${encoded}`, '_blank');
    }

    // Remove file (POST preferred but permit GET as server accepts both)
    async function removeFile(filename) {
        try {
            const response = await fetch(`/remove/${encodeURIComponent(filename)}`, { method: 'POST' });
            const result = await response.json();
            if (!response.ok) {
                showFlashMessage(result.error || 'Error removing file', 'error');
            } else {
                // Remove immediately from UI; socket event will do the same for other clients
                const el = document.querySelector(`[data-filename="${CSS.escape(filename)}"]`);
                if (el) el.remove();
                showFlashMessage(result.message || 'File removed', 'success');
            }
        } catch (error) {
            console.error('Error removing file:', error);
            showFlashMessage('Error removing file', 'error');
        }
    }
});

// Helper functions (global)
function showFlashMessage(message, type = 'info') {
    const flashContainer = document.querySelector('.flash-messages') || createFlashContainer();

    const messageElement = document.createElement('div');
    messageElement.className = `flash-message ${type}`;
    messageElement.textContent = message;

    flashContainer.appendChild(messageElement);

    // Remove the message after 3 seconds (fade out)
    setTimeout(() => {
        messageElement.style.opacity = '0';
        setTimeout(() => messageElement.remove(), 300);
    }, 3000);
}

function createFlashContainer() {
    const container = document.createElement('div');
    container.className = 'flash-messages';
    document.body.appendChild(container);
    return container;
}
