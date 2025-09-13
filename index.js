const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs').promises;
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'urls.json');


app.use(express.json());


let urlMappings = {};
const clientConnections = new Map(); 
const pendingDeliveries = new Map(); 


// Load URL mappings from disk 
async function loadUrlMappings() {
    try {
        const data = await fs.readFile(DATA_FILE, 'utf8');
        if (!data.trim()) {
            urlMappings = {};
        } else {
            urlMappings = JSON.parse(data);
        }
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.error('Error loading URL mappings:', error);
        }
        urlMappings = {};
    }
}

async function saveUrlMappings() {
    try {
        await fs.writeFile(DATA_FILE, JSON.stringify(urlMappings, null, 2));
    } catch (error) {
        console.error('Error saving URL mappings:', error);
    }
}

// Generate a random 5-character code
function generateShortCode() {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < 5; i++) {
        result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    return result;
}

function generateUniqueShortCode() {
    let shortCode;
    do {
        shortCode = generateShortCode();
    } while (urlMappings[shortCode]);
    return shortCode;
}


// Get the base URL for the server
function getBaseUrl(req) {
    return `${req.protocol}://${req.get('host')}`;
}


function scheduleRetry(deliveryId, shortUrl, clientId, attempt = 1) {
    const maxAttempts = 5;
    const retryDelays = [1000, 2000, 5000, 10000, 30000];
    const delivery = pendingDeliveries.get(deliveryId);
    // Find the shortCode from the shortUrl
    const shortCode = shortUrl.split('/').pop();
    const urlEntry = urlMappings[shortCode];
    const now = new Date().toISOString();
    if (!delivery || delivery.status !== 'pending') {
        // Stop retrying if already acknowledged or failed
        return;
    }
    if (attempt > maxAttempts) {
        console.error(`Failed to deliver shortened URL after ${maxAttempts} attempts:`, shortUrl);
        // Mark as failed
        const prev = pendingDeliveries.get(deliveryId);
        if (prev) {
            pendingDeliveries.set(deliveryId, { ...prev, status: 'failed', attempt });
        }
        if (urlEntry && urlEntry.deliveryHistory) {
            urlEntry.deliveryHistory.push({
                event: 'failed',
                deliveryId,
                attempt,
                timestamp: now
            });
        }
        saveUrlMappings();
        return;
    }
    const delay = retryDelays[Math.min(attempt - 1, retryDelays.length - 1)];
    if (urlEntry && urlEntry.deliveryHistory) {
        urlEntry.deliveryHistory.push({
            event: 'retry',
            deliveryId,
            attempt,
            timestamp: now
        });
    }
    saveUrlMappings();
    console.log(`Scheduling retry ${attempt} for delivery ${deliveryId} in ${delay}ms`);
    setTimeout(() => {
        const ws = clientConnections.get(clientId);
        const delivery = pendingDeliveries.get(deliveryId);
        if (!delivery || delivery.status !== 'pending') {
            // Stop retrying if already acknowledged or failed
            return;
        }
        // Always retry up to maxAttempts, even if the client is not connected
        if (ws && ws.readyState === WebSocket.OPEN) {
            sendShortenedUrl(ws, shortUrl, deliveryId, clientId, attempt);
        } else {
            if (urlEntry && urlEntry.deliveryHistory) {
                urlEntry.deliveryHistory.push({
                    event: 'cancel',
                    deliveryId,
                    attempt,
                    timestamp: new Date().toISOString()
                });
                saveUrlMappings();
            }
            scheduleRetry(deliveryId, shortUrl, clientId, attempt + 1);
        }
    }, delay);
}


// Actually send the shortened URL to the client via WebSocket
function sendShortenedUrl(ws, shortUrl, deliveryId, clientId, attempt = 1) {
    const delivery = pendingDeliveries.get(deliveryId);
    if (delivery && delivery.status && delivery.status !== 'pending') {
        // Do not send if already acknowledged or failed
        return;
    }
    // Find the shortCode from the shortUrl
    const shortCode = shortUrl.split('/').pop();
    const urlEntry = urlMappings[shortCode];
    const now = new Date().toISOString();
    if (urlEntry && urlEntry.deliveryHistory) {
        urlEntry.deliveryHistory.push({
            event: 'send',
            attempt,
            deliveryId,
            timestamp: now
        });
        urlEntry.attempts = attempt;
    }
    const message = JSON.stringify({
        type: 'shortened_url',
        shortenedURL: shortUrl,
        deliveryId: deliveryId
    });
    try {
        ws.send(message);
        console.log(`Sent shortened URL to client ${clientId} (attempt ${attempt}):`, shortUrl);
        const prev = pendingDeliveries.get(deliveryId);
        pendingDeliveries.set(deliveryId, {
            shortUrl,
            clientId,
            attempt,
            timestamp: Date.now(),
            status: 'pending'
        });
        // Wait for acknowledgment, then retry if needed
        setTimeout(() => {
            const delivery = pendingDeliveries.get(deliveryId);
            if (delivery && delivery.status === 'pending') {
                console.log(`No acknowledgment received for delivery ${deliveryId}, scheduling retry`);
                scheduleRetry(deliveryId, shortUrl, clientId, attempt + 1);
            }
        }, 5000);
        saveUrlMappings();
    } catch (error) {
        console.error('Error sending message:', error);
        scheduleRetry(deliveryId, shortUrl, clientId, attempt + 1);
    }
}


// POST /url - Shorten a URL and notify the client via WebSocket
app.post('/url', async (req, res) => {
    const { url } = req.body;
    const clientId = req.headers['x-client-id'];
    if (!url) {
        return res.status(400).json({ error: 'URL parameter is required' });
    }
    if (!clientId) {
        return res.status(400).json({ error: 'X-Client-ID header is required' });
    }
    const ws = clientConnections.get(clientId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        return res.status(400).json({ error: 'WebSocket connection required for this client ID' });
    }
    try {
        const shortCode = generateUniqueShortCode();
        const baseUrl = getBaseUrl(req);
        const shortenedUrl = `${baseUrl}/${shortCode}`;
        const now = new Date().toISOString();
        urlMappings[shortCode] = {
            code: shortCode,
            url,
            attempts: 1,
            status: 'active',
            createdAt: now,
            lastAccessedAt: null,
            accessCount: 0,
            deliveryHistory: [],
            metadata: {
                userAgent: req.headers['user-agent'] || null,
                clientIP: req.ip || req.socket?.remoteAddress || null,
                referrer: req.headers['referer'] || req.headers['referrer'] || null
            }
        };
        await saveUrlMappings();
        console.log(`Shortened ${url} to ${shortenedUrl}`);
        const deliveryId = `del_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        sendShortenedUrl(ws, shortenedUrl, deliveryId, clientId);
        res.status(202).json({ message: 'URL shortening initiated' });
    } catch (error) {
        console.error('Error processing URL:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});


// GET /:shortCode - Retrieve the original URL 
app.get('/:shortCode', (req, res) => {
    const { shortCode } = req.params;
    const entry = urlMappings[shortCode];
    if (entry) {
        entry.accessCount = (entry.accessCount || 0) + 1;
        entry.lastAccessedAt = new Date().toISOString();
        saveUrlMappings(); 
        res.json({ url: entry.url });
    } else {
        res.status(404).json({ error: 'Short URL not found' });
    }
});


// Create HTTP and WebSocket servers
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });


wss.on('connection', (ws, req) => {
    console.log('New WebSocket connection established');
    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message.toString());
            if (data.type === 'client_register') {
                const clientId = data.clientId;
                clientConnections.set(clientId, ws);
                console.log(`Client registered with ID: ${clientId}`);
                ws.send(JSON.stringify({
                    type: 'registration_success',
                    clientId: clientId
                }));
            } else if (data.type === 'delivery_ack') {
                const deliveryId = data.deliveryId;
                if (pendingDeliveries.has(deliveryId)) {
                    const prev = pendingDeliveries.get(deliveryId);
                    pendingDeliveries.set(deliveryId, { ...prev, status: 'acknowledged' });
                    const shortUrl = prev.shortUrl;
                    const shortCode = shortUrl.split('/').pop();
                    const urlEntry = urlMappings[shortCode];
                    const now = new Date().toISOString();
                    if (urlEntry && urlEntry.deliveryHistory) {
                        urlEntry.deliveryHistory.push({
                            event: 'acknowledged',
                            deliveryId,
                            timestamp: now
                        });
                        urlEntry.status = 'acknowledged';
                        saveUrlMappings();
                    }
                    console.log(`Received acknowledgment for delivery ${deliveryId}`);
                } 
            }
        } catch (error) {
            console.error('Error processing WebSocket message:', error);
        }
    });
    ws.on('close', () => {
        // Remove client connection on disconnect
        for (const [clientId, connection] of clientConnections.entries()) {
            if (connection === ws) {
                clientConnections.delete(clientId);
                console.log(`Client ${clientId} disconnected`);
                break;
            }
        }
    });
    ws.on('error', (error) => {
        console.error('WebSocket error:', error);
    });
});


// Start the server
async function startServer() {
    await loadUrlMappings();
    server.listen(PORT, () => {
        console.log(`URL Shortener Server running on http://localhost:${PORT}`);
        console.log(`WebSocket server running on ws://localhost:${PORT}`);
    });
}
startServer().catch(console.error);

