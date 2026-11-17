/*
 * Copyright (c) 2025-present echo. All Rights Reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * This file is part of the NextDoc4j project.
 */
package top.nextdoc4j.plugin.gateway.rewrite;

import org.junit.jupiter.api.Test;
import top.nextdoc4j.adapter.jackson2.Jackson2DocJsonMapper;
import top.nextdoc4j.adapter.jackson3.Jackson3DocJsonMapper;
import top.nextdoc4j.core.gateway.enums.GatewaySecuritySchemeType;
import top.nextdoc4j.core.gateway.model.GatewaySecurityScheme;
import top.nextdoc4j.core.json.DocArrayNode;
import top.nextdoc4j.core.json.DocJsonMapper;
import top.nextdoc4j.core.json.DocJsonNode;
import top.nextdoc4j.core.json.DocObjectNode;
import top.nextdoc4j.plugin.gateway.configuration.GatewayDocProperties;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class GatewayDocOpenApiRewriterTest {

    private final DocJsonMapper jsonMapper = new Jackson2DocJsonMapper();

    @Test
    void shouldRemoveDuplicatedServicePrefixFromSwaggerConfigUrls() throws Exception {
        GatewayDocOpenApiRewriter rewriter = createRewriter(new GatewayDocProperties());

        String result = rewriter.rewriteBody("/api/admin/v3/api-docs/swagger-config", """
            {"urls":[
              {"name":"登录管理","url":"/api/admin/v3/api-docs/auth"},
              {"name":"系统管理","url":"/v3/api-docs/sys"}
            ]}
            """);

        assertEquals(List.of("/v3/api-docs/auth", "/v3/api-docs/sys"), extractUrls(result, jsonMapper));
    }

    @Test
    void shouldNotRewriteGatewayRootSwaggerConfigUrls() throws Exception {
        GatewayDocOpenApiRewriter rewriter = createRewriter(new GatewayDocProperties());

        String result = rewriter.rewriteBody("/v3/api-docs/swagger-config", """
            {"urls":[{"name":"后台管理","url":"/api/admin/v3/api-docs"}]}
            """);

        assertEquals(List.of("/api/admin/v3/api-docs"), extractUrls(result, jsonMapper));
    }

    @Test
    void shouldSupportCustomDocPathWhenRewritingSwaggerConfigUrls() throws Exception {
        GatewayDocProperties properties = new GatewayDocProperties();
        properties.setDocPath("/docs");
        GatewayDocOpenApiRewriter rewriter = createRewriter(properties);

        String result = rewriter.rewriteBody("/api/admin/docs/swagger-config", """
            {"urls":[{"name":"登录管理","url":"/api/admin/docs/auth"}]}
            """);

        assertEquals(List.of("/docs/auth"), extractUrls(result, jsonMapper));
    }

    @Test
    void shouldRewriteSwaggerConfigUrlsWithJackson3() throws Exception {
        DocJsonMapper jackson3Mapper = new Jackson3DocJsonMapper();
        GatewayDocOpenApiRewriter rewriter = new GatewayDocOpenApiRewriter(new GatewayDocProperties(),
            jackson3Mapper,
            path -> null);

        String result = rewriter.rewriteBody("/api/admin/v3/api-docs/swagger-config", """
            {"urls":[{"name":"登录管理","url":"/api/admin/v3/api-docs/auth"}]}
            """);

        assertEquals(List.of("/v3/api-docs/auth"), extractUrls(result, jackson3Mapper));
    }

    @Test
    void shouldRewriteByteBodyAndReuseEquivalentResult() throws Exception {
        GatewayDocOpenApiRewriter rewriter = createRewriter(new GatewayDocProperties());
        byte[] source = "{\"urls\":[{\"name\":\"登录管理\",\"url\":\"/api/admin/v3/api-docs/auth\"}]}"
            .getBytes(StandardCharsets.UTF_8);

        byte[] first = rewriter.rewriteBody("/api/admin/v3/api-docs/swagger-config", source,
            StandardCharsets.UTF_8);
        byte[] second = rewriter.rewriteBody("/api/admin/v3/api-docs/swagger-config", source,
            StandardCharsets.UTF_8);

        assertEquals("/v3/api-docs/auth", extractUrls(new String(first, StandardCharsets.UTF_8), jsonMapper).get(0));
        assertEquals(new String(first, StandardCharsets.UTF_8), new String(second, StandardCharsets.UTF_8));
    }

    @Test
    void shouldPreserveExplicitOperationSecurityWithJackson2() throws Exception {
        assertExplicitOperationSecurity(new Jackson2DocJsonMapper());
    }

    @Test
    void shouldPreserveExplicitOperationSecurityWithJackson3() throws Exception {
        assertExplicitOperationSecurity(new Jackson3DocJsonMapper());
    }

    /**
     * 显式空数组保持匿名，null/未声明继承默认鉴权，显式要求与 scopes 不被改写。
     */
    private void assertExplicitOperationSecurity(DocJsonMapper mapper) throws Exception {
        GatewayDocOpenApiRewriter rewriter = new GatewayDocOpenApiRewriter(propertiesWithGlobalScheme(), mapper,
            path -> null);

        String result = rewriter.rewriteBody("/v3/api-docs", """
            {
              "security":[{"Authorization":[]}],
              "paths":{
                "/explicit-empty":{"get":{"security":[]}},
                "/null-security":{"get":{"security":null}},
                "/missing-security":{"get":{}},
                "/explicit-requirement":{"get":{"security":[{"OAuth2":["read","write"]},{"ApiKey":[]}]}}
              }
            }
            """);

        assertEquals("[]", operationSecurity(result, "/explicit-empty", mapper));
        assertEquals("[{\"Authorization\":[]}]", operationSecurity(result, "/null-security", mapper));
        assertEquals("[{\"Authorization\":[]}]", operationSecurity(result, "/missing-security", mapper));
        assertEquals("[{\"OAuth2\":[\"read\",\"write\"]},{\"ApiKey\":[]}]",
            operationSecurity(result, "/explicit-requirement", mapper));
        assertNull(mapper.readTree(result).asObject().get("security"));
    }

    @Test
    void shouldMoveRootSecurityToOperationsAndKeepExplicitOperationSecurity() throws Exception {
        GatewayDocOpenApiRewriter rewriter = createRewriter(new GatewayDocProperties());

        String result = rewriter.rewriteBody("/v3/api-docs", """
            {
              "security":[{"Legacy":["scope"]}],
              "paths":{
                "/missing":{"get":{}},
                "/explicit-empty":{"get":{"security":[]}},
                "/explicit":{"get":{"security":[{"Custom":[]}]}}
              }
            }
            """);

        assertEquals("[{\"Legacy\":[\"scope\"]}]", operationSecurity(result, "/missing", jsonMapper));
        assertEquals("[]", operationSecurity(result, "/explicit-empty", jsonMapper));
        assertEquals("[{\"Custom\":[]}]", operationSecurity(result, "/explicit", jsonMapper));
        assertNull(jsonMapper.readTree(result).asObject().get("security"));
    }

    @Test
    void shouldMarkAnonymousPathAsExplicitlyEmpty() throws Exception {
        GatewayDocProperties properties = propertiesWithGlobalScheme();
        GatewayDocProperties.AnonymousRule rule = new GatewayDocProperties.AnonymousRule();
        rule.setServiceId("user-service");
        rule.setPaths(List.of("/public/**"));
        properties.getSecurity().getAnonymous().add(rule);

        GatewayDocOpenApiRewriter rewriter = new GatewayDocOpenApiRewriter(properties, jsonMapper,
            path -> "user-service");

        String result = rewriter.rewriteBody("/v3/api-docs", """
            {"paths":{
              "/public/info":{"get":{}},
              "/public/declared":{"get":{"security":[{"Custom":[]}]}},
              "/private/info":{"get":{}}
            }}
            """);

        assertEquals("[]", operationSecurity(result, "/public/info", jsonMapper));
        assertEquals("[]", operationSecurity(result, "/public/declared", jsonMapper));
        assertEquals("[{\"Authorization\":[]}]", operationSecurity(result, "/private/info", jsonMapper));
    }

    /**
     * 创建带 Authorization HTTP Bearer 全局方案的网关文档配置。
     *
     * @return 网关文档配置
     */
    private GatewayDocProperties propertiesWithGlobalScheme() {
        GatewayDocProperties properties = new GatewayDocProperties();
        GatewaySecurityScheme scheme = new GatewaySecurityScheme();
        scheme.setType(GatewaySecuritySchemeType.HTTP);
        scheme.setScheme("bearer");
        properties.getSecurity().getGlobalSchemes().put("Authorization", scheme);
        return properties;
    }

    /**
     * 读取指定 GET 接口的 security 字段并序列化为 JSON。
     *
     * @param json   重写后的文档 JSON
     * @param path   接口路径
     * @param mapper JSON 映射器
     * @return security 字段的 JSON 文本
     * @throws Exception JSON 解析或序列化失败
     */
    private String operationSecurity(String json, String path, DocJsonMapper mapper) throws Exception {
        DocJsonNode security = mapper.readTree(json).asObject()
            .get("paths").asObject()
            .get(path).asObject()
            .get("get").asObject()
            .get("security");
        assertNotNull(security);
        assertTrue(security.isArray());
        return mapper.writeValueAsString(security);
    }

    /**
     * 创建使用 Jackson 2 JSON 适配器的网关文档重写器。
     *
     * @param properties 网关文档配置
     * @return 网关文档重写器
     */
    private GatewayDocOpenApiRewriter createRewriter(GatewayDocProperties properties) {
        return new GatewayDocOpenApiRewriter(properties, jsonMapper, path -> null);
    }

    /**
     * 从 swagger-config JSON 中提取所有分组文档 URL。
     *
     * @param json       swagger-config JSON 文本
     * @param jsonMapper JSON 映射器
     * @return 按原顺序排列的分组文档 URL
     * @throws Exception JSON 解析失败时抛出
     */
    private List<String> extractUrls(String json, DocJsonMapper jsonMapper) throws Exception {
        DocObjectNode root = jsonMapper.readTree(json).asObject();
        DocJsonNode urlsNode = root.get("urls");
        DocArrayNode urls = urlsNode.asArray();
        List<String> values = new ArrayList<>();
        urls.forEachElement(node -> values.add(node.asObject().get("url").asText()));
        return values;
    }
}
