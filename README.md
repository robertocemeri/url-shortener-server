## Real Usage Examples

### 1. Register a WebSocket Client

Before shortening a URL, the client must establish a WebSocket connection and register with a unique client ID.

Example using `wscat` (install with `npm install -g wscat`):

```sh
wscat -c ws://localhost:3000
```

Then, in the WebSocket session, register your client:

```json
{"type": "client_register", "clientId": "user123"}
```

### 2. Shorten a URL (HTTP POST)

Send a POST request to `/url` with the URL to shorten and your client ID in the header:

```sh
curl -X POST http://localhost:3000/url \
	-H "Content-Type: application/json" \
	-H "X-Client-ID: user123" \
	-d '{"url": "https://classcalc.com"}'
```

- The HTTP response will be:
	```json
	{"message": "URL shortening initiated"}
	```
- The shortened URL will be sent to your WebSocket client as:
	```json
	{"type":"shortened_url","shortenedURL":"http://localhost:3000/abc12","deliveryId":"del_..."}
	```

### 3. Acknowledge Delivery (WebSocket)

After receiving the shortened URL, acknowledge it via WebSocket:

```json
{"type": "delivery_ack", "deliveryId": "del_..."}
```

### 4. Retrieve the Original URL (HTTP GET)

Use the shortened URL to retrieve the original:

```sh
curl http://localhost:3000/abc12
```

Response:

```json
{"url": "https://classcalc.com"}
```
# URL Shortener Server

## Description
A simple Node.js server for shortening URLs, storing and redirecting short links using a JSON file as storage.

## Build Instructions

Build an app server and implement a POST request endpoint (`/url`) that receives a URL through a parameter called `url`. This endpoint will shorten the URL following the rules below:

- Generate a random 5 character code that accepts both letters and numbers.
- Append the generated code to the server's base URL (e.g. localhost, 127.0.0.1).
- Associate the above result with the URL sent by the client and persist it. Don't use a database for this, but consider that read/write operations will be asynchronous.

After shortening the URL, the server has to return the result to the client, but not through the request's response. Feel free to choose any protocol to achieve this. Be prepared to receive a response back from the client through the same protocol acknowledging that it has received the result. Also consider that the client may not acknowledge back due to connection issues (unstable connection, temporary connection loss, etc.), so if that is the case, the server needs to take any actions necessary to ensure the result gets delivered to the client.

The client will then be able to make a GET request using the shortened URL and the server will return a JSON object with a key called `url` pointing to the original URL.


## How It Works

1. The server exposes a POST endpoint at `/url` that accepts a JSON body with a `url` parameter.
2. When a URL is received, the server generates a random 5-character alphanumeric code.
3. The code is appended to the server's base URL to form the shortened URL.
4. The mapping between the code and the original URL is saved asynchronously in a JSON file (`urls.json`).
5. The shortened URL is sent back to the client using a protocol other than the HTTP response (e.g., WebSocket, Server-Sent Events, etc.).
6. The client must acknowledge receipt of the shortened URL. If not acknowledged, the server will retry delivery.
7. When a GET request is made to the shortened URL, the server responds with a JSON object containing the original URL.


Client: `POST http://localhost:3000/url` params: `{ "url": "classcalc.com" }`

Server generates shortened URL: `http://localhost:3000/a2b34`

Server: Sends back to the client (not through the above HTTP Request's response) `{ "shortenedURL": "http://localhost:3000/a2b34" }`

Client: `GET http://localhost:3000/a2b34`

Server: Returns the following response to the GET request above - `{ "url": "classcalc.com" }`
