# Start with the Wiki.js base image
FROM ghcr.io/requarks/wiki:latest

# Expose the Wiki.js port
EXPOSE 3000

# Start the Wiki.js server
CMD ["node", "server"]