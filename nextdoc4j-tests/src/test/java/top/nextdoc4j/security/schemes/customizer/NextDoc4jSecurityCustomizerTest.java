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
package top.nextdoc4j.security.schemes.customizer;

import com.fasterxml.jackson.databind.JsonNode;
import io.swagger.v3.core.util.Json;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.PathItem;
import io.swagger.v3.oas.models.Paths;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import org.junit.jupiter.api.Test;
import top.nextdoc4j.security.core.enhancer.NextDoc4jPathExcluder;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class NextDoc4jSecurityCustomizerTest {

    @Test
    void shouldKeepExplicitAnonymousSecurity() {
        Operation operation = new Operation();
        operation.setSecurity(new ArrayList<>());
        OpenAPI openApi = openApi("/demo", operation);

        customizer(List.of()).customise(openApi);

        assertNotNull(operation.getSecurity());
        assertTrue(operation.getSecurity().isEmpty());
    }

    @Test
    void shouldAddDefaultSecurityWhenOperationSecurityIsUndeclared() {
        Operation operation = new Operation();
        OpenAPI openApi = openApi("/demo", operation);

        customizer(List.of()).customise(openApi);

        assertNotNull(operation.getSecurity());
        assertEquals(1, operation.getSecurity().size());
        assertEquals(Set.of("Authorization"), operation.getSecurity().get(0).keySet());
    }

    @Test
    void shouldPreserveExplicitRequirementsAndScopes() {
        SecurityRequirement oauth2 = new SecurityRequirement().addList("OAuth2", List.of("read", "write"));
        SecurityRequirement apiKey = new SecurityRequirement().addList("ApiKey");
        Operation operation = new Operation();
        operation.setSecurity(new ArrayList<>(List.of(oauth2, apiKey)));
        OpenAPI openApi = openApi("/demo", operation);

        customizer(List.of()).customise(openApi);

        assertEquals(List.of(oauth2, apiKey), operation.getSecurity());
    }

    /**
     * 文档排除规则优先于接口上的显式鉴权声明；此处不执行业务鉴权。
     */
    @Test
    void shouldMarkExcludedPathAnonymousEvenIfSecurityDeclared() {
        Operation operation = new Operation();
        operation.setSecurity(new ArrayList<>(List.of(new SecurityRequirement().addList("Authorization"))));
        OpenAPI openApi = openApi("/open/info", operation);

        customizer(List.of(() -> Set.of("/open/**"))).customise(openApi);

        assertNotNull(operation.getSecurity());
        assertTrue(operation.getSecurity().isEmpty());
    }

    @Test
    void shouldNotAccumulateSecurityWhenCustomisedRepeatedly() {
        Operation operation = new Operation();
        Operation excludedOperation = new Operation();
        OpenAPI openApi = openApi("/demo", operation);
        openApi.getPaths().addPathItem("/open/info", new PathItem().get(excludedOperation));
        NextDoc4jSecurityCustomizer customizer = customizer(List.of(() -> Set.of("/open/**")));

        customizer.customise(openApi);
        customizer.customise(openApi);

        assertEquals(1, openApi.getSecurity().size());
        assertEquals(1, operation.getSecurity().size());
        assertNotNull(excludedOperation.getSecurity());
        assertTrue(excludedOperation.getSecurity().isEmpty());
    }

    @Test
    void shouldSerializeExplicitAnonymousSecurityAsEmptyArray() throws Exception {
        Operation operation = new Operation();
        operation.setSecurity(new ArrayList<>());
        OpenAPI openApi = openApi("/demo", operation);

        customizer(List.of()).customise(openApi);

        JsonNode root = Json.mapper().readTree(Json.mapper().writeValueAsString(openApi));
        JsonNode security = root.path("paths").path("/demo").path("get").path("security");
        assertTrue(security.isArray());
        assertEquals(0, security.size());
        assertEquals(1, root.path("security").size());
    }

    /**
     * 创建带 Authorization HTTP Bearer 方案的定制器。
     *
     * @param excluders 路径排除器
     * @return 安全定制器
     */
    private NextDoc4jSecurityCustomizer customizer(List<NextDoc4jPathExcluder> excluders) {
        SecurityScheme scheme = new SecurityScheme()
            .type(SecurityScheme.Type.HTTP)
            .scheme("bearer");
        Components components = new Components().addSecuritySchemes("Authorization", scheme);
        return new NextDoc4jSecurityCustomizer(components, excluders);
    }

    /**
     * 创建只包含一个 GET 接口的 OpenAPI 文档。
     *
     * @param path      接口路径
     * @param operation 接口定义
     * @return OpenAPI 文档
     */
    private OpenAPI openApi(String path, Operation operation) {
        return new OpenAPI().paths(new Paths().addPathItem(path, new PathItem().get(operation)));
    }
}
