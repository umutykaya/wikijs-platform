# Start with the Wiki.js base image
FROM ghcr.io/requarks/wiki:2

# Expose the Wiki.js port
EXPOSE 3000

# Environment variables to configure the external PostgreSQL connection
ENV DB_TYPE=postgres
ENV DB_HOST=mw-db-cluster.cluster-cvyccmsgwfog.eu-west-1.rds.amazonaws.com
ENV DB_PORT=5432
ENV DB_USER=wikijs
ENV DB_PASS=ZhGdRdt5JQJDKUHA7sndyE2ZlW6aBxSd
ENV DB_NAME=wiki

# Start the Wiki.js server
CMD ["node", "server"]