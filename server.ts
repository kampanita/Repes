import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import fs from "fs";

const SUGGESTIONS_FILE = path.join(process.cwd(), "suggestions.json");

// Ensure suggestions file exists
if (!fs.existsSync(SUGGESTIONS_FILE)) {
  fs.writeFileSync(SUGGESTIONS_FILE, JSON.stringify([], null, 2));
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  app.post("/api/suggestions", (req, res) => {
    try {
      const suggestion = req.body;
      const suggestions = JSON.parse(fs.readFileSync(SUGGESTIONS_FILE, "utf-8"));
      
      const newSuggestion = {
        ...suggestion,
        id: Date.now().toString(),
        status: "pending",
        timestamp: new Date().toISOString()
      };

      suggestions.push(newSuggestion);
      fs.writeFileSync(SUGGESTIONS_FILE, JSON.stringify(suggestions, null, 2));
      
      res.status(201).json({ message: "Suggestion received", id: newSuggestion.id });
    } catch (error) {
      console.error("Error saving suggestion:", error);
      res.status(500).json({ error: "Failed to save suggestion" });
    }
  });

  app.get("/api/suggestions", (req, res) => {
    try {
      const suggestions = JSON.parse(fs.readFileSync(SUGGESTIONS_FILE, "utf-8"));
      res.json(suggestions);
    } catch (error) {
      res.status(500).json({ error: "Failed to load suggestions" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
